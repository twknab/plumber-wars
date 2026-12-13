#!/usr/bin/env bash
# One-command deploy to Cloud Run (builds the container with Cloud Build, no local Docker needed).
# Usage: bash deploy/deploy.sh [PROJECT_ID] [REGION]
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f .env ] && set -a && . ./.env && set +a   # GCP_PROJECT / GCP_REGION live in .env (gitignored)
project="${1:-${GCP_PROJECT:?set GCP_PROJECT in .env (see .env.example) or pass it as the first argument}}"
region="${2:-${GCP_REGION:-us-west1}}"
npm test
git rev-parse --short HEAD > .build-id   # stamped on the title screen (Cloud Build has no .git)
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com --project "$project"
gcloud run deploy plumber-wars \
  --project "$project" --region "$region" --source . \
  --allow-unauthenticated --port 8080 \
  --cpu 1 --memory 256Mi --min-instances 0 --max-instances 2 --concurrency 80 --timeout 60
url="${PUBLIC_URL:-$(gcloud run services describe plumber-wars --project "$project" --region "$region" --format='value(status.url)')}"   # custom domain if set in .env
echo "Live at: $url"
npx --yes qrcode -o deploy/plumber-wars-qr.png -w 600 "$url"
npx --yes qrcode "$url" </dev/null
echo "QR code saved to deploy/plumber-wars-qr.png"
