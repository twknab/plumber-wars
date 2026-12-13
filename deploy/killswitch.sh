#!/usr/bin/env bash
# Sets up the cost kill switch (safe to re-run): a private Cloud Run service that closes the game to public
# traffic when the budget is spent or traffic floods. See infra/killswitch/index.mjs and the README.
# Usage: bash deploy/killswitch.sh [PROJECT_ID] [REGION]
#   GCP_BUDGET (in .env) = billingAccounts/XXXXXX-XXXXXX-XXXXXX/budgets/<id>; without it only the traffic alert is wired.
# Turn the game back on after a trip:  gcloud run services update plumber-wars --region us-west1 --ingress all
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f .env ] && set -a && . ./.env && set +a
project="${1:-${GCP_PROJECT:?set GCP_PROJECT in .env (see .env.example) or pass it as the first argument}}"
region="${2:-${GCP_REGION:-us-west1}}"
game=plumber-wars
name=plumber-wars-killswitch          # the service, topic, subscription and service account all share this name
max_rps="${KILLSWITCH_MAX_RPS:-20}"   # trip when requests stay above this many per second for 5 minutes
max_gb_hour="${KILLSWITCH_MAX_GB_PER_HOUR:-2}"   # ...or when more than this many GB leave in an hour
g() { gcloud --project "$project" --quiet "$@"; }
number="$(g projects describe "$project" --format='value(projectNumber)')"
topic="projects/$project/topics/$name"
sa="$name@$project.iam.gserviceaccount.com"
push_sa="$name-push@$project.iam.gserviceaccount.com"

g services enable run.googleapis.com cloudbuild.googleapis.com pubsub.googleapis.com monitoring.googleapis.com

# Identities: one the switch runs as (may update the game service, nothing else), one Pub/Sub calls it as.
g iam service-accounts describe "$sa" >/dev/null 2>&1 || g iam service-accounts create "$name" --display-name "Plumber Wars kill switch"
g iam service-accounts describe "$push_sa" >/dev/null 2>&1 || g iam service-accounts create "$name-push" --display-name "Plumber Wars kill switch (Pub/Sub push)"
sleep 10   # new accounts take a moment to be usable in IAM bindings
g run services add-iam-policy-binding "$game" --region "$region" --member "serviceAccount:$sa" --role roles/run.developer >/dev/null
game_sa="$(g run services describe "$game" --region "$region" --format='value(spec.template.spec.serviceAccountName)')"
g iam service-accounts add-iam-policy-binding "$game_sa" --member "serviceAccount:$sa" --role roles/iam.serviceAccountUser >/dev/null

# The switch itself: private, reachable only from inside the project (Pub/Sub push counts as inside).
g run deploy "$name" --region "$region" --source infra/killswitch --service-account "$sa" \
  --no-allow-unauthenticated --ingress internal --cpu 1 --memory 128Mi --min-instances 0 --max-instances 1 --timeout 30 \
  --set-env-vars "PROJECT=$project,REGION=$region,SERVICE=$game"
url="$(g run services describe "$name" --region "$region" --format='value(status.url)')"
g run services add-iam-policy-binding "$name" --region "$region" --member "serviceAccount:$push_sa" --role roles/run.invoker >/dev/null

g pubsub topics describe "$name" >/dev/null 2>&1 || g pubsub topics create "$name"
g pubsub subscriptions describe "$name" >/dev/null 2>&1 || g pubsub subscriptions create "$name" --topic "$name" \
  --push-endpoint "$url" --push-auth-service-account "$push_sa" --ack-deadline 60 \
  --message-retention-duration 1h --min-retry-delay 10s --max-retry-delay 300s --expiration-period never

# Sender 1: the billing budget (its data lags by hours, so it is the backstop, not the fast trip).
if [ -n "${GCP_BUDGET:-}" ]; then
  g pubsub topics add-iam-policy-binding "$name" --member serviceAccount:billing-budget-alert@system.gserviceaccount.com --role roles/pubsub.publisher >/dev/null
  gcloud billing budgets update "$GCP_BUDGET" --notifications-rule-pubsub-topic "$topic" --quiet >/dev/null
  echo "Budget wired: $GCP_BUDGET"
else
  echo "GCP_BUDGET not set: skipping the budget (traffic alert only)."
fi

# Sender 2: a traffic alert that trips within minutes of a flood.
channel="$(g beta monitoring channels list --filter "displayName=\"$name\"" --format 'value(name)' | head -1)"
[ -n "$channel" ] || channel="$(g beta monitoring channels create --display-name "$name" --type pubsub --channel-labels "topic=$topic" --format 'value(name)')"
g pubsub topics add-iam-policy-binding "$name" --member "serviceAccount:service-$number@gcp-sa-monitoring-notification.iam.gserviceaccount.com" --role roles/pubsub.publisher >/dev/null
policy_file="$(mktemp)"; trap 'rm -f "$policy_file"' EXIT
cat > "$policy_file" <<JSON
{
  "displayName": "$name: traffic flood",
  "documentation": { "content": "Trips the Plumber Wars kill switch (deploy/killswitch.sh). Turn the game back on with: gcloud run services update $game --region $region --ingress all", "mimeType": "text/markdown" },
  "combiner": "OR",
  "notificationChannels": ["$channel"],
  "conditions": [
    { "displayName": "more than $max_rps requests/s for 5 minutes",
      "conditionThreshold": {
        "filter": "resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"$game\" AND metric.type=\"run.googleapis.com/request_count\"",
        "aggregations": [{ "alignmentPeriod": "60s", "perSeriesAligner": "ALIGN_RATE", "crossSeriesReducer": "REDUCE_SUM" }],
        "comparison": "COMPARISON_GT", "thresholdValue": $max_rps, "duration": "300s" } },
    { "displayName": "more than $max_gb_hour GB sent in an hour",
      "conditionThreshold": {
        "filter": "resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"$game\" AND metric.type=\"run.googleapis.com/container/network/sent_bytes_count\"",
        "aggregations": [{ "alignmentPeriod": "3600s", "perSeriesAligner": "ALIGN_SUM", "crossSeriesReducer": "REDUCE_SUM" }],
        "comparison": "COMPARISON_GT", "thresholdValue": $((max_gb_hour * 1000000000)), "duration": "0s" } }
  ]
}
JSON
old="$(g monitoring policies list --filter "displayName=\"$name: traffic flood\"" --format 'value(name)' | head -1)"
if [ -n "$old" ]; then g monitoring policies update "$old" --policy-from-file "$policy_file" >/dev/null
else g monitoring policies create --policy-from-file "$policy_file" >/dev/null; fi

echo "Kill switch ready. Self-test (changes nothing):  gcloud pubsub topics publish $name --project $project --message '{\"selfTest\":true}'"
