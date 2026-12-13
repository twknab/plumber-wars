// Leaderboard rules: only sane entries reach Firestore.
import test from 'node:test';
import assert from 'node:assert/strict';
import { validateEntry, clientIp, makeLimiter, JOBS, MAX_JOB } from '../server/scores.mjs';

const bests = Array.from({ length: JOBS }, (_, i) => (i < 5 ? 3000 : 0));

test('a normal entry: score is the sum of per-job bests, jobs cleared counted', () => {
  const v = validateEntry({ initials: 'tjk', hero: 'milan', bests });
  assert.deepEqual(v, { initials: 'TJK', score: 15000, cleared: 5, hero: 'milan', player: null });
  assert.equal(validateEntry({ initials: 'TJK', bests, player: 'abc123def456ghi' }).player, 'abc123def456ghi');
  assert.equal(validateEntry({ initials: 'TJK', bests, player: '../../evil' }).player, null);
});

test('rejects bad initials, hateful initials and impossible scores', () => {
  assert.ok(validateEntry({ initials: 'AB', bests }).error);
  assert.ok(validateEntry({ initials: 'KKK', bests }).error);
  assert.ok(validateEntry({ initials: 'ABC', bests: bests.slice(1) }).error);
  assert.ok(validateEntry({ initials: 'ABC', bests: bests.map((n, i) => (i ? n : MAX_JOB + 1)) }).error);
  assert.ok(validateEntry({ initials: 'ABC', bests: bests.map(() => 0) }).error, 'needs at least one job');
  assert.ok(validateEntry({ initials: 'ABC', bests: bests.map(n => n + 0.5) }).error);
  assert.equal(validateEntry({ initials: 'ABC', hero: '<script>', bests }).hero, '');
});

test('the client address is the one Cloud Run appended, never one the caller typed', () => {
  assert.equal(clientIp('203.0.113.9'), '203.0.113.9');
  assert.equal(clientIp('1.2.3.4, 203.0.113.9'), '203.0.113.9', 'a spoofed first hop is ignored');
  assert.equal(clientIp(' 9.9.9.9 ,8.8.8.8 , 203.0.113.9 '), '203.0.113.9');
  assert.equal(clientIp(undefined, '127.0.0.1'), '127.0.0.1', 'falls back to the socket (local dev)');
  assert.equal(clientIp('', ''), '');
});

test('score posts are throttled per client and overall', () => {
  const l = makeLimiter({ perClientMs: 20000, perMinute: 3 });
  assert.equal(l.blocked('a', 0), null, 'a first post at time zero is allowed');
  l.accept('a', 0);
  assert.equal(l.blocked('a', 19999), 'client');
  assert.equal(l.blocked('a', 20000), null);
  l.accept('b', 1000); l.accept('c', 2000);
  assert.equal(l.blocked('d', 3000), 'busy', 'a fresh address is still held once the minute is full');
  assert.equal(l.blocked('d', 60000), null, 'the overall cap resets each minute');
});
