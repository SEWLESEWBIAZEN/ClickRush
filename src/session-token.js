'use strict';
const { createHmac, timingSafeEqual } = require('node:crypto');

function signSessionToken(payloadData, secret) {
  if (typeof secret !== 'string' || secret.length < 32) throw new Error('Session secret must contain at least 32 characters.');
  const payload = Buffer.from(JSON.stringify(payloadData)).toString('base64url');
  const signature = createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}

function readSessionToken(token, secret, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (typeof token !== 'string' || token.length > 1024 || typeof secret !== 'string' || secret.length < 32) return null;
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const [payload, signature] = parts;
  const expected = createHmac('sha256', secret).update(payload).digest();
  const actual = Buffer.from(signature, 'base64url');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString());
    if (!/^[a-f0-9-]{36}$/i.test(data.playerId) || !Number.isInteger(data.exp) || data.exp <= nowSeconds) return null;
    if (data.type === 'guest') return { playerId: data.playerId, type: 'guest', exp: data.exp };
    if (data.type === 'account' && /^[a-f0-9-]{36}$/i.test(data.sessionId)) {
      return { playerId: data.playerId, sessionId: data.sessionId, type: 'account', exp: data.exp };
    }
    return null;
  } catch { return null; }
}

module.exports = { signSessionToken, readSessionToken };
