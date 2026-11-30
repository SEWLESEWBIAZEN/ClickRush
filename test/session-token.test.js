'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { signSessionToken, readSessionToken } = require('../src/session-token');
const secret = 'test-secret-that-is-long-enough-for-session-signing';
const playerId = 'd9428888-122b-11e1-b85c-61cd3cbb3210';
const sessionId = 'a9428888-122b-11e1-b85c-61cd3cbb3210';

test('account token verifies and preserves session claims', () => {
  const token = signSessionToken({ type: 'account', playerId, sessionId, exp: 2000 }, secret);
  assert.deepEqual(readSessionToken(token, secret, 1000), { type: 'account', playerId, sessionId, exp: 2000 });
});

test('guest token verifies but cannot masquerade as account token', () => {
  const token = signSessionToken({ type: 'guest', playerId, exp: 2000 }, secret);
  assert.equal(readSessionToken(token, secret, 1000).type, 'guest');
});

test('expired, tampered, malformed and wrong-secret tokens are rejected', () => {
  const token = signSessionToken({ type: 'guest', playerId, exp: 1000 }, secret);
  assert.equal(readSessionToken(token, secret, 1000), null);
  assert.equal(readSessionToken(`${token}x`, secret, 500), null);
  assert.equal(readSessionToken(token, 'another-secret-that-is-long-enough-123', 500), null);
  assert.equal(readSessionToken('not-a-token', secret, 500), null);
});

test('signing rejects weak secrets', () => {
  assert.throws(() => signSessionToken({ type: 'guest' }, 'weak'));
});
