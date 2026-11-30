import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Miniflare } from 'miniflare';

const allowed = 'https://aoyn1xw.github.io';
function runtime(t, extra = {}, upstream = () => Response.json({ ok: true })) {
  const sends = [];
  const mf = new Miniflare({
    modules: true, scriptPath: resolve('reminder-worker/src/index.js'),
    compatibilityDate: '2026-07-30',
    durableObjects: { REMINDER_GATE: { className: 'ReminderGate', useSQLite: true } },
    bindings: { ALLOWED_ORIGINS: allowed, TELEGRAM_BOT_TOKEN: 'dummy', TELEGRAM_CHAT_ID: 'private-chat', VISITOR_HASH_SECRET: 'test-hash-secret', ...extra.bindings },
    outboundService: async request => {
      sends.push({ url: request.url, body: await request.json() });
      return upstream();
    },
    ...Object.fromEntries(Object.entries(extra).filter(([key]) => key !== 'bindings'))
  });
  let stopped = false;
  const stop = async () => { if (!stopped) { stopped = true; await mf.dispose(); } };
  t.after(stop);
  const send = (ip = '192.0.2.1', init = {}, path = '/remind') => mf.dispatchFetch(`https://reminder.example${path}`, {
    method: 'POST', ...init, headers: { Origin: allowed, 'CF-Connecting-IP': ip, 'X-CS50-Reminder': '1', ...init.headers }
  });
  return { mf, sends, send, stop };
}

test('success sends only the fixed plain-text message to the secret destination', async t => {
  const { send, sends } = runtime(t);
  const response = await send();
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { code: 'sent' });
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), allowed);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(sends.length, 1);
  assert.equal(sends[0].url, 'https://api.telegram.org/botdummy/sendMessage');
  assert.deepEqual(Object.keys(sends[0].body).sort(), ['chat_id', 'text']);
  assert.equal(sends[0].body.chat_id, 'private-chat');
  assert.match(sends[0].body.text, /CS50x/);
  assert.doesNotMatch(JSON.stringify(sends), /192\.0\.2/);
});

test('simultaneous requests from one visitor reserve exactly one slot', async t => {
  const { send, sends } = runtime(t);
  const results = await Promise.all(Array.from({ length: 12 }, () => send()));
  assert.equal(results.filter(response => response.status === 200).length, 1);
  for (const response of results.filter(response => response.status === 429)) {
    assert.equal((await response.json()).code, 'visitor_cooldown');
    assert.ok(Number(response.headers.get('Retry-After')) > 86300);
  }
  assert.equal(sends.length, 1);
});

test('changing IP, spoofed forwarding headers and parallel traffic cannot exceed five sends', async t => {
  const { send, sends } = runtime(t);
  const results = await Promise.all(Array.from({ length: 25 }, (_, index) => send(`192.0.2.${index}`, { headers: { 'X-Forwarded-For': `203.0.113.${index}` } })));
  assert.equal(results.filter(response => response.status === 200).length, 5);
  assert.equal(results.filter(response => response.status === 429).length, 20);
  assert.equal(sends.length, 5);
  const blocked = await send('198.51.100.1');
  assert.equal((await blocked.json()).code, 'daily_limit');
});

test('invalid methods, origins, paths, bodies and missing intent never send', async t => {
  const { send, sends } = runtime(t);
  const cases = [
    [{ method: 'GET' }, '/remind', 405],
    [{ headers: { Origin: 'https://evil.example' } }, '/remind', 403],
    [{ headers: { Origin: '' } }, '/remind', 403],
    [{}, '/anything', 404], [{}, '/remind?chat_id=other', 404],
    [{ body: '{"message":"custom","chat_id":"other"}' }, '/remind', 400],
    [{ headers: { 'X-CS50-Reminder': '' } }, '/remind', 400]
  ];
  for (const [init, path, status] of cases) assert.equal((await send('192.0.2.1', init, path)).status, status);
  const preflight = await send('192.0.2.1', { method: 'OPTIONS', headers: { 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'x-cs50-reminder' } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Methods'), 'POST');
  assert.equal((await send('192.0.2.1', { method: 'OPTIONS', headers: { 'Access-Control-Request-Method': 'DELETE' } })).status, 403);
  assert.equal(sends.length, 0);
});

for (const [name, upstream] of [
  ['HTTP error', () => new Response('private upstream detail', { status: 500 })],
  ['Telegram rejection', () => Response.json({ ok: false, description: 'private detail' })],
  ['malformed JSON', () => new Response('not json')],
  ['network error', () => { throw new Error('offline'); }]
]) test(`${name} consumes the slot and never retries or leaks upstream details`, async t => {
  const { send, sends } = runtime(t, {}, upstream);
  for (let index = 0; index < 5; index++) {
    const response = await send(`192.0.2.${index}`);
    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), { code: 'delivery_failed' });
  }
  assert.equal((await send('192.0.2.0')).status, 429);
  assert.equal((await send('198.51.100.1')).status, 429);
  assert.equal(sends.length, 5);
});

test('missing secret fails closed', async t => {
  const { send, sends } = runtime(t, { bindings: { VISITOR_HASH_SECRET: '' } });
  assert.equal((await send()).status, 503);
  assert.equal(sends.length, 0);
});

test('reservations survive a full runtime restart', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'cs50-test-'));

  const first = runtime(t, { durableObjectsPersist: directory });
  for (let index = 0; index < 5; index++) assert.equal((await first.send(`192.0.2.${index}`)).status, 200);
  await first.stop();
  const second = runtime(t, { durableObjectsPersist: directory });
  assert.equal((await second.send('192.0.2.0')).status, 429);
  assert.equal((await second.send('198.51.100.1')).status, 429);
  assert.equal(second.sends.length, 0);
  await second.stop();
  await rm(directory, { recursive: true, force: true });
});

test('missing or failing limiter binding cannot send', async () => {
  const { default: worker } = await import('../src/index.js');
  const env = { ALLOWED_ORIGINS: allowed, TELEGRAM_BOT_TOKEN: 'dummy', TELEGRAM_CHAT_ID: 'dummy', VISITOR_HASH_SECRET: 'dummy' };
  const request = () => new Request('https://reminder.example/remind', { method: 'POST', headers: { Origin: allowed, 'CF-Connecting-IP': '192.0.2.1', 'X-CS50-Reminder': '1' } });
  assert.equal((await worker.fetch(request(), env)).status, 503);
  env.REMINDER_GATE = { getByName() { throw new Error('storage unavailable'); } };
  assert.equal((await worker.fetch(request(), env)).status, 503);
  assert.equal((await worker.fetch(new Request('https://reminder.example/remind', { method: 'POST', headers: { Origin: allowed, 'X-CS50-Reminder': '1', 'X-Forwarded-For': '192.0.2.1' } }), env)).status, 503);
});

test('24-hour expiry reopens slots and alarm removes expired hashes in real SQLite', async t => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile('reminder-worker/src/index.js', 'utf8');
  // Test-only clock and inspection seam, never included in the production script.
  const script = source + `
export class ClockGate extends ReminderGate {
  async fetch(request) {
    const clock = Number(request.headers.get('Test-Now'));
    Date.now = () => clock;
    if (new URL(request.url).pathname === '/alarm') {
      await this.alarm();
      return Response.json(this.ctx.storage.sql.exec('SELECT * FROM reservations').toArray());
    }
    return super.fetch(request);
  }
}`;
  const { mf, sends } = runtime(t, { scriptPath: undefined, script,
    durableObjects: { REMINDER_GATE: { className: 'ClockGate', useSQLite: true } } });
  const namespace = await mf.getDurableObjectNamespace('REMINDER_GATE');
  const stub = namespace.get(namespace.idFromName('clock-test'));
  const start = Date.now() + 86_400_000;
  const send = (index, now) => stub.fetch('https://gate/reserve', { method: 'POST', body: index.toString(16).padStart(64, '0'), headers: { 'Test-Now': String(now) } });
  for (let index = 0; index < 5; index++) assert.equal((await send(index, start)).status, 200);
  assert.equal((await send(6, start + 86_399_999)).status, 429);
  const alarm = await stub.fetch('https://gate/alarm', { headers: { 'Test-Now': String(start + 86_400_000) } });
  assert.deepEqual(await alarm.json(), []);
  assert.equal((await send(0, start + 86_400_000)).status, 200);
  assert.equal(sends.length, 6);
});
