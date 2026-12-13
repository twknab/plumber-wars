// The kill switch closes the game only on a real over-budget or open-alert message.
import test from 'node:test';
import assert from 'node:assert/strict';
import { decide } from '../infra/killswitch/decide.mjs';

test('budget messages close the game only once spend reaches the budget', () => {
  assert.equal(decide({ costAmount: 4.2, budgetAmount: 10 }).action, 'ignore');
  assert.equal(decide({ costAmount: 10, budgetAmount: 10 }).action, 'close');
  assert.equal(decide({ costAmount: 31.5, budgetAmount: 10, budgetDisplayName: 'x' }).action, 'close');
  assert.equal(decide({ costAmount: 5, budgetAmount: 0 }).action, 'ignore', 'a zero budget is not a signal');
  assert.equal(decide({ costAmount: 'lots', budgetAmount: 10 }).action, 'ignore');
});

test('traffic alerts close the game when they open, not when they clear', () => {
  assert.equal(decide({ incident: { state: 'open', policy_name: 'flood' } }).action, 'close');
  assert.equal(decide({ incident: { state: 'closed' } }).action, 'ignore');
  assert.equal(decide({ incident: {} }).action, 'ignore');
});

test('anything else is ignored, and a self-test never closes the game', () => {
  for (const junk of [null, undefined, 'close', 42, [], {}, { close: true }]) assert.equal(decide(junk).action, 'ignore');
  assert.equal(decide({ selfTest: true }).action, 'selftest');
  assert.equal(decide({ selfTest: 'true', costAmount: 1, budgetAmount: 10 }).action, 'ignore');
});
