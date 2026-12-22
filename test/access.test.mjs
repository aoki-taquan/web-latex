import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createSign } from 'node:crypto';
import { authenticate, AuthError } from '../src/worker/access.ts';

const ISS = 'https://team.cloudflareaccess.com';
const AUD = 'aud-123';
const env = { ACCESS_TEAM_DOMAIN: 'team', ACCESS_AUD: AUD };
const good = generateKeyPairSync('rsa', { modulusLength: 2048 });
const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const now = () => Math.floor(Date.now() / 1000);

function token(claims = {}, key = good, header = { alg: 'RS256', kid: 'k1' }) {
  const body = { aud: [AUD], iss: ISS, exp: now() + 600, nbf: now(), sub: 'u1', email: 'taro@example.com', ...claims };
  const head = `${b64(header)}.${b64(body)}`;
  return `${head}.${createSign('RSA-SHA256').update(head).sign(key.privateKey).toString('base64url')}`;
}

// Stand-in for the team domain: the key set and the identity endpoint.
let identityName = '山田 太郎';
globalThis.fetch = async (url) => {
  if (String(url) === `${ISS}/cdn-cgi/access/certs`) {
    return Response.json({ keys: [{ ...good.publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256' }] });
  }
  if (String(url) === `${ISS}/cdn-cgi/access/get-identity`) {
    return identityName ? Response.json({ name: identityName }) : new Response('{}', { status: 404 });
  }
  throw new Error(`unexpected fetch ${url}`);
};

const request = (tok, how = 'header') =>
  new Request('https://app.example/api/session', {
    headers: tok ? (how === 'header' ? { 'cf-access-jwt-assertion': tok } : { cookie: `x=1; CF_Authorization=${tok}` }) : {},
  });
const rejects = (req, status, e = env) =>
  assert.rejects(authenticate(req, e), (err) => err instanceof AuthError && err.status === status);

test('a valid token yields the name from the Access identity', async () => {
  assert.deepEqual(await authenticate(request(token()), env), { id: 'u1', name: '山田 太郎', email: 'taro@example.com' });
  assert.equal((await authenticate(request(token(), 'cookie'), env)).name, '山田 太郎');
});

test('falls back to the e-mail local part, and to common_name for service tokens', async () => {
  identityName = '';
  assert.equal((await authenticate(request(token({ sub: 'u2', email: 'hanako@example.com' })), env)).name, 'hanako');
  assert.equal((await authenticate(request(token({ sub: '', email: undefined, common_name: 'bot.access' })), env)).name, 'bot.access');
});

test('rejects missing, forged and mis-addressed tokens', async () => {
  await rejects(request(null), 401);
  await rejects(request('not-a-jwt'), 401);
  await rejects(request(token({}, other)), 401);
  await rejects(request(token({ aud: ['someone-else'] })), 401);
  await rejects(request(token({ iss: 'https://evil.cloudflareaccess.com' })), 401);
  await rejects(request(token({ exp: now() - 5 })), 401);
  await rejects(request(token({}, good, { alg: 'none', kid: 'k1' })), 401);
  await rejects(request(token({}, good, { alg: 'RS256', kid: 'unknown' })), 401);
  const [h, p, s] = token().split('.');
  const tampered = `${h}.${b64({ ...JSON.parse(Buffer.from(p, 'base64url')), email: 'admin@example.com' })}.${s}`;
  await rejects(request(tampered), 401);
});

test('fails closed when Access is not configured', async () => {
  await rejects(request(token()), 503, {});
  await rejects(request(token()), 503, { ACCESS_TEAM_DOMAIN: 'team' });
  assert.equal((await authenticate(request(null), { AUTH_DISABLED: 'true' })).id, 'dev');
});
