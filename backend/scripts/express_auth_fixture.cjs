// Internal loopback harness. Never use with a real database or real secrets.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const load = (name) => require(path.join(root, 'server/node_modules', name));
const jwt = load('jsonwebtoken');
const bcrypt = load('bcryptjs');
const mode = process.argv[2];

if (mode === 'crypto') {
  const input = JSON.parse(fs.readFileSync(0, 'utf8'));
  const key = process.env.MATHLOGS_AUTH_SIGNING_KEY;
  assert(key && key.startsWith('fixture-only-'));
  const claims = jwt.verify(input.token, key, { algorithms: ['HS256'] });
  const start = process.hrtime.bigint();
  const samples = [];
  let verified = false;
  for (let i = 0; i < 12; i++) {
    const before = process.hrtime.bigint();
    verified = bcrypt.compareSync(input.password, input.hash);
    samples.push(Number(process.hrtime.bigint() - before) / 1e6);
  }
  const jwtMs = [];
  for (let i = 0; i < 200; i++) {
    const before = process.hrtime.bigint();
    jwt.verify(input.token, key, { algorithms: ['HS256'] });
    jwtMs.push(Number(process.hrtime.bigint() - before) / 1e6);
  }
  process.stdout.write(JSON.stringify({ claims, verified, passwordMs: samples, jwtMs,
    wallMs: Number(process.hrtime.bigint() - start) / 1e6 }));
} else if (mode === 'expo') {
  const input = JSON.parse(fs.readFileSync(0, 'utf8'));
  const origin = new URL(input.origin);
  const key = process.env.MATHLOGS_AUTH_SIGNING_KEY;
  assert(key && key.startsWith('fixture-only-') && process.env.NODE_ENV === 'test');
  assert.equal(origin.protocol, 'http:');
  assert.equal(origin.hostname, '127.0.0.1');
  const { SessionRecoveryCoordinator, isSessionRejection } = require(
    path.join(root, 'mobile/services/sessionRecovery.ts')
  );
  const bearer = (token) => ({ Authorization: 'Bearer ' + token });
  const profile = (token) => fetch(origin.origin + '/api/auth/me', { headers: bearer(token) });
  const post = (endpoint, body, access) => fetch(origin.origin + endpoint, {
    method: 'POST', body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...(access ? bearer(access) : {}) },
  });
  const claims = jwt.verify(input.session.token, key, { algorithms: ['HS256'] });
  const legacy = { ...claims };
  delete legacy.tokenUse;
  const reissued = jwt.sign(legacy, key, { algorithm: 'HS256' });
  const expiredAt = Math.floor(Date.now() / 1000);
  const expired = jwt.sign({ ...legacy, iat: expiredAt - 12, exp: expiredAt - 2 }, key, { algorithm: 'HS256' });
  let stored = { token: expired, refreshToken: input.session.refreshToken };
  let refreshed = 0;
  const manager = new SessionRecoveryCoordinator({
    readRefreshToken: async () => stored?.refreshToken ?? null,
    requestRefresh: async (refreshToken) => {
      refreshed++;
      const response = await post('/api/auth/refresh', { refreshToken });
      if (!response.ok) throw { response: { status: response.status, data: await response.text() } };
      return response.json();
    },
    persistTokens: async (tokens, old, current) => {
      assert(current());
      assert.equal(stored.token, old);
      stored = tokens;
    },
    discardTokens: async () => {},
    clearPersistedSession: async (_, current) => { assert(current()); stored = null; },
    isDefiniteRefreshFailure: isSessionRejection,
    applySession: () => {},
    notifySession: () => {},
  });
  (async () => {
    assert.equal((await profile(reissued)).status, 200);
    const initial = await profile(expired);
    assert(isSessionRejection({ response: { status: initial.status, data: await initial.text() } }));
    manager.setSession(expired);
    const tokens = await Promise.all([manager.recover(expired), manager.recover(expired)]);
    assert.equal(tokens[0], tokens[1]);
    assert.equal(refreshed, 1);
    assert.equal((await profile(tokens[0])).status, 200);
    const currentRefresh = stored.refreshToken;
    assert.equal((await post('/api/auth/logout', { refreshToken: currentRefresh }, tokens[0])).status, 200);
    assert.equal((await profile(tokens[0])).status, 403);
    await assert.rejects(() => manager.recover(tokens[0]), isSessionRejection);
    assert.equal(stored, null);
    process.stdout.write(JSON.stringify({ expiredBearerRejected: true, nodeSignedAccessAcceptedByFastAPI: true,
      singleFlightOnRealEndpoint: true, rotatedPairPersisted: true, logoutAndRevocation: true,
      staleSessionCleared: true }));
  })().catch(() => { process.stderr.write('Expo fixture bridge failed\n'); process.exit(1); });
} else {
  assert.equal(mode, 'serve');
  const url = new URL(process.env.DATABASE_URL);
  const socket = url.searchParams.get('host');
  assert.equal(process.env.NODE_ENV, 'test');
  assert(process.env.JWT_SECRET.startsWith('fixture-only-'));
  assert.equal(url.hostname, 'localhost');
  assert.equal(url.username, 'mathlogs_m1_owner');
  assert.equal(url.pathname, '/mathlogs_m1');
  assert.equal(url.password, '');
  assert(socket && /^\/(?:private\/)?tmp\/mathlogs-m1\.[A-Za-z0-9]+\/socket$/.test(socket));
  assert.equal(fs.statSync(socket).mode & 0o777, 0o700);
  assert.equal(fs.statSync(socket).uid, process.getuid());

  (async () => {
    const { PrismaClient } = load('@prisma/client');
    let count = 0;
    const p = new PrismaClient({
      datasources: { db: { url: process.env.DATABASE_URL + '&connection_limit=3' } },
      log: [{emit: 'event', level: 'query'}],
    });
    p.$on('query', () => count++);
    const [row] = await p.$queryRaw`SELECT current_database() AS db, current_user AS who,
      inet_server_addr() IS NULL AS local, current_setting('mathlogs.m1_isolation_id',true) AS marker`;
    assert.deepEqual(row, { db: 'mathlogs_m1', who: 'mathlogs_m1_owner', local: true,
      marker: process.env.MATHLOGS_DB_ISOLATION_ID });
    global.prisma = p;
    if (process.env.MATHLOGS_IDENTITY_PARITY === '1') {
      // These mocks are installed before requiring the application. Only the
      // fixture parent receives delivery data via the process pipe.
      let lastDelivery = null;
      function replace(file, overrides) {
        const source = require.resolve(path.join(root, 'server/src/utils', file));
        const original = require(source);
        require.cache[source].exports = { ...original, ...overrides };
      }
      function capture(kind, recipient, value) {
        lastDelivery = { kind, recipient, value };
      }
      replace('email.ts', {
        sendOtpEmail: async (recipient, otp) => {
          capture('otp', recipient, otp);
          return { success: true };
        },
        sendSetupLinkEmail: async (recipient, { setupLink }) => {
          capture('setup', recipient, new URL(setupLink).searchParams.get('token'));
          return { success: true };
        },
      });
      replace('whatsapp.ts', {
        sendOtpWhatsApp: async (recipient, otp) => {
          capture('otp', recipient, otp);
          return true;
        },
        sendSetupLinkWhatsApp: async (recipient, { setupLink }) => {
          capture('setup', recipient, new URL(setupLink).searchParams.get('token'));
          return true;
        },
      });
      replace('secureLogger.ts', {
        secureLogger: { info() {}, debug() {}, error() {}, warn() {} },
      });
      process.on('SIGUSR1', () => {
        process.stdout.write('M2_DELIVERY=' + JSON.stringify(lastDelivery) + '\n');
        lastDelivery = null;
      });
    }
    const { createApp } = require(path.join(root, 'server/src/index.ts'));
    const app = createApp();
    const recoveryFixture = process.env.MATHLOGS_BROWSER_RECOVERY_SEED;
    const serve = recoveryFixture ? load('express')() : app;
    if (recoveryFixture) {
      require('./learner_recovery_fixture.cjs')(serve, p, jwt, process.env.JWT_SECRET, JSON.parse(recoveryFixture));
      serve.use(app);
    }
    const server = serve.listen(0, '127.0.0.1', () => {
      process.stdout.write('M2_PORT=' + server.address().port + '\n');
    });
    // Instrument the fixture process out of band. No additional HTTP route is installed.
    process.on('SIGUSR2', () => process.stdout.write('M2_STATS=' + JSON.stringify({
      queries: count, cpuMicros: process.cpuUsage(), rssBytes: process.memoryUsage().rss,
    }) + '\n'));
  })().catch(() => { process.stderr.write('Fixture bridge failed\n'); process.exit(1); });
}
