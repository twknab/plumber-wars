// What to do with one Pub/Sub message. Pure, so the rules are tested (tests/killswitch.test.js).
// Two senders publish to the topic:
//   - Cloud Billing budget:   { costAmount, budgetAmount, budgetDisplayName, ... }  (repeats a few times an hour)
//   - Cloud Monitoring alert: { incident: { state: 'open' | 'closed', policy_name, ... } }
// And one by hand: { selfTest: true } re-saves the game's current setting to prove the switch has access.
export function decide(msg) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return { action: 'ignore', why: 'not a JSON object' };
  if (msg.selfTest === true) return { action: 'selftest', why: 'self-test' };
  if (msg.incident && typeof msg.incident === 'object') {
    return msg.incident.state === 'open'
      ? { action: 'close', why: `traffic alert "${msg.incident.policy_name || 'unnamed'}" opened` }
      : { action: 'ignore', why: `traffic alert is ${msg.incident.state || 'in an unknown state'}` };
  }
  if ('costAmount' in msg && 'budgetAmount' in msg) {
    const cost = Number(msg.costAmount), budget = Number(msg.budgetAmount);
    if (!Number.isFinite(cost) || !Number.isFinite(budget) || budget <= 0) return { action: 'ignore', why: 'unreadable budget amounts' };
    return cost >= budget
      ? { action: 'close', why: `spend ${cost} reached the budget of ${budget} (${msg.budgetDisplayName || 'budget'})` }
      : { action: 'ignore', why: `spend ${cost} is under the budget of ${budget}` };
  }
  return { action: 'ignore', why: 'unrecognized message' };
}
