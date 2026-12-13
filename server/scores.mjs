// Leaderboard rules, shared by the server and the tests.
// A score is the sum of the player's best score on each of the 16 jobs (see progress.totalScore()).
export const TOP_N = 10;
export const JOBS = 16;
export const MAX_JOB = 5000; // a perfect job lands around 3,500-4,000; anything above this is not a real run
const HEROES = ['dalton', 'milan', 'jared'];
// Arcade initials: three letters. The game is crude on purpose, but nothing hateful goes on the board.
const BLOCK = new Set(['KKK', 'NIG', 'NGR', 'FAG', 'FGT', 'KYK', 'KIK', 'SPK', 'CHK', 'JAP', 'WOP', 'GOK', 'COC', 'RAP', 'NAZ', 'SS1', 'HTL']);

export function cleanInitials(s) { return String(s || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3); }

export function validateEntry(body) {
  if (!body || typeof body !== 'object') return { error: 'bad entry' };
  const initials = cleanInitials(body.initials);
  if (initials.length !== 3) return { error: 'initials must be 3 letters' };
  if (BLOCK.has(initials)) return { error: 'pick different initials' };
  const bests = body.bests;
  if (!Array.isArray(bests) || bests.length !== JOBS || !bests.every(n => Number.isInteger(n) && n >= 0 && n <= MAX_JOB)) return { error: 'bad scores' };
  const score = bests.reduce((a, b) => a + b, 0);
  if (score <= 0) return { error: 'finish a job first' };
  const cleared = bests.filter(n => n > 0).length;
  const hero = HEROES.includes(body.hero) ? body.hero : '';
  // one row per player: a random id the game keeps in local storage (replays update your row, not add rows)
  const player = typeof body.player === 'string' && /^[a-z0-9]{12,40}$/.test(body.player) ? body.player : null;
  return { initials, score, cleared, hero, player };
}

// --- submit throttling ---------------------------------------------------------------------------
// The caller's real address. Cloud Run appends the address it actually saw to X-Forwarded-For, so only
// the LAST entry can be trusted; anything before it is whatever the caller chose to send.
export function clientIp(xff, remote = '') {
  const hops = String(xff || '').split(',').map(s => s.trim()).filter(Boolean);
  return hops.pop() || remote || '';
}

// Two limits on accepted score posts, both per server instance: one per client every `perClientMs`, and
// `perMinute` in total, so a crowd of addresses still can't run up Firestore reads and writes.
export function makeLimiter({ perClientMs = 20000, perMinute = 20, maxClients = 5000 } = {}) {
  const recent = new Map(); // ip -> time of that client's last accepted post
  let windowStart = 0, inWindow = 0;
  const roll = now => { if (now - windowStart >= 60000) { windowStart = now; inWindow = 0; } };
  return {
    // null when the post may go ahead, else why not: 'client' (this caller, too soon) or 'busy' (everyone)
    blocked(ip, now = Date.now()) {
      roll(now);
      if (now - (recent.get(ip) ?? -Infinity) < perClientMs) return 'client';
      return inWindow >= perMinute ? 'busy' : null;
    },
    accept(ip, now = Date.now()) {
      roll(now); inWindow++;
      if (recent.size >= maxClients) recent.clear();
      recent.set(ip, now);
    },
  };
}
