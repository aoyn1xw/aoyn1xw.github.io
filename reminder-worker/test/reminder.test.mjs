import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { reminderCompatibilityDate } from '../../scripts/reminder-runtime.mjs';

const allowed = 'https://aoyn1xw.github.io';
const webhookSecret = 'test-webhook-secret-at-least-32-bytes';

function runtime(t, extra = {}, upstream = () => Response.json({ ok: true })) {
  const sends = [];
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, scriptPath: resolve('reminder-worker/src/index.js'),
    compatibilityDate: reminderCompatibilityDate,
    durableObjects: { REMINDER_GATE: { className: 'ReminderGate', useSQLite: true } },
    bindings: {
      ALLOWED_ORIGINS: allowed,
      TELEGRAM_BOT_TOKEN: 'dummy',
      TELEGRAM_CHAT_ID: '123456789',
      VISITOR_HASH_SECRET: 'test-hash-secret',
      TELEGRAM_WEBHOOK_SECRET: webhookSecret,
      ...extra.bindings
    },
    outboundService: async request => {
      sends.push({ url: request.url, body: await request.json() });
      return upstream();
    },
    ...Object.fromEntries(Object.entries(extra).filter(([key]) => key !== 'bindings'))
  }));
  let stopped = false;
  const stop = async () => { if (!stopped) { stopped = true; await mf.dispose(); } };
  t.after(stop);
  const send = (ip = '192.0.2.1', init = {}, path = '/remind') => mf.dispatchFetch(`https://reminder.example${path}`, {
    method: 'POST', ...init, headers: { Origin: allowed, 'CF-Connecting-IP': ip, 'X-CS50-Reminder': '1', ...init.headers }
  });
  const webhook = (update, init = {}, path = '/telegram-webhook') => {
    const method = init.method ?? 'POST';
    return mf.dispatchFetch(`https://reminder.example${path}`, {
      method,
      ...init,
      ...(method === 'GET' || method === 'HEAD'
        ? {}
        : { body: typeof update === 'string' ? update : JSON.stringify(update) }),
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Bot-Api-Secret-Token': webhookSecret,
        ...init.headers
      }
    });
  };
  return { mf, sends, send, webhook, stop };
}

function ownerUpdate(updateId, text, options = {}) {
  const nowSec = options.date ?? Math.floor(Date.now() / 1000);
  return {
    update_id: updateId,
    message: {
      message_id: options.messageId ?? updateId,
      date: nowSec,
      chat: { id: options.chatId ?? 123456789, type: options.chatType ?? 'private' },
      from: { id: options.fromId ?? 123456789, is_bot: options.isBot ?? false },
      text
    }
  };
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
  assert.equal(sends[0].body.chat_id, '123456789');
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

  const first = runtime(t, { resourcePersistencePath: directory });
  for (let index = 0; index < 5; index++) assert.equal((await first.send(`192.0.2.${index}`)).status, 200);
  await first.stop();
  const second = runtime(t, { resourcePersistencePath: directory });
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

test('wrangler.toml allowlists both production origins without wildcards', async () => {
  const { readFile } = await import('node:fs/promises');
  const toml = await readFile('reminder-worker/wrangler.toml', 'utf8');
  const match = /^ALLOWED_ORIGINS\s*=\s*"([^"]+)"/m.exec(toml);
  assert.ok(match);
  const origins = match[1].split(',').map(v => v.trim());
  assert.deepEqual(origins, ['https://aoyn1xw.github.io', 'https://ayon1xw.tech']);
  assert.equal(origins.some(o => o.includes('*')), false);
});

test('configured custom origin is allowed and unlisted origins are rejected', async t => {
  const { send } = runtime(t, { bindings: { ALLOWED_ORIGINS: 'https://aoyn1xw.github.io,https://ayon1xw.tech' } });
  const ok = await send('192.0.2.10', { headers: { Origin: 'https://ayon1xw.tech' } });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('Access-Control-Allow-Origin'), 'https://ayon1xw.tech');
  const bad = await send('192.0.2.11', { headers: { Origin: 'https://sub.ayon1xw.tech' } });
  assert.equal(bad.status, 403);
});

test('telegram webhook enforces secret auth, fail-closed config, strict routing, size limit, and owner identity', async t => {
  {
    const { webhook, sends } = runtime(t, { bindings: { TELEGRAM_WEBHOOK_SECRET: '' } });
    assert.equal((await webhook(ownerUpdate(1, '/sleep'))).status, 503);
    assert.equal(sends.length, 0);
  }

  const { webhook, send, sends } = runtime(t);
  assert.equal((await webhook(ownerUpdate(1, '/sleep'), { method: 'GET' })).status, 405);
  assert.equal((await webhook(ownerUpdate(1, '/sleep'), {}, '/telegram-webhook?extra=1')).status, 404);
  assert.equal((await webhook(ownerUpdate(1, '/sleep'), { headers: { 'X-Telegram-Bot-Api-Secret-Token': '' } })).status, 403);
  assert.equal((await webhook(ownerUpdate(1, '/sleep'), { headers: { 'X-Telegram-Bot-Api-Secret-Token': 'wrong' } })).status, 403);
  assert.equal((await webhook('not-json')).status, 400);
  assert.equal((await webhook('x'.repeat(17 * 1024))).status, 413);

  // Wrong chat, wrong sender, group chat, bot sender, and non-command text are ignored silently.
  for (const update of [
    ownerUpdate(2, '/sleep', { chatId: 999999 }),
    ownerUpdate(3, '/sleep', { fromId: 999999 }),
    ownerUpdate(4, '/sleep', { chatType: 'group' }),
    ownerUpdate(5, '/sleep', { isBot: true }),
    ownerUpdate(6, 'hello there'),
    ownerUpdate(7, '/unknown'),
    { update_id: 8, edited_message: { message_id: 8, date: Math.floor(Date.now() / 1000), chat: { id: 123456789, type: 'private' }, from: { id: 123456789, is_bot: false }, text: '/sleep' } }
  ]) {
    const res = await webhook(update);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).code, 'ignored');
  }
  assert.equal(sends.length, 0);
  assert.equal((await send()).status, 200);
});

test('/sleep pauses reminders without exposing wake time or consuming slots, and /wake + /status work privately', async t => {
  const { webhook, send, sends } = runtime(t);

  // Default /sleep pauses reminders for 8h.
  const sleepRes = await webhook(ownerUpdate(10, '/sleep'));
  assert.equal(sleepRes.status, 200);
  assert.equal((await sleepRes.json()).code, 'sleeping');
  assert.equal(sends.length, 1);
  assert.match(sends[0].body.text, /paused for 8h/i);

  // Visitor attempts while paused fail closed with 503 paused, no Retry-After, no Telegram send, and no slot consumed.
  for (let i = 0; i < 6; i++) {
    const blocked = await send(`192.0.2.${i}`);
    assert.equal(blocked.status, 503);
    assert.deepEqual(await blocked.json(), { code: 'paused' });
    assert.equal(blocked.headers.get('Retry-After'), null);
  }
  assert.equal(sends.length, 1);

  // /status reports paused state and 0/5 usage privately.
  const statusPaused = await webhook(ownerUpdate(11, '/status'));
  assert.equal(statusPaused.status, 200);
  assert.match(sends[1].body.text, /State: Paused/);
  assert.match(sends[1].body.text, /Rolling 24h usage: 0\/5/);

  // Invalid /sleep durations reply with usage without mutating pause state.
  for (const [index, badText] of [[12, '/sleep 4m'], [13, '/sleep 8d'], [14, '/sleep forever'], [15, '/wake now']]) {
    const bad = await webhook(ownerUpdate(index, badText));
    assert.equal((await bad.json()).code, 'usage');
  }
  assert.equal((await send('192.0.2.0')).status, 503);

  // /wake resumes immediately; all 5 slots remain available including previously blocked IP.
  const wakeRes = await webhook(ownerUpdate(16, '/wake'));
  assert.equal((await wakeRes.json()).code, 'woke');
  assert.match(sends.at(-1).body.text, /resumed/i);
  for (let i = 0; i < 5; i++) {
    assert.equal((await send(`192.0.2.${i}`)).status, 200);
  }
  assert.equal((await send('192.0.2.99')).status, 429);

  // /status reports active state and 5/5 usage.
  await webhook(ownerUpdate(17, '/status'));
  assert.match(sends.at(-1).body.text, /State: Active/);
  assert.match(sends.at(-1).body.text, /Rolling 24h usage: 5\/5/);
});

test('duplicate, delayed, out-of-order, and stale webhook deliveries cannot extend pause or override newer commands', async t => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile('reminder-worker/src/index.js', 'utf8');
  const script = source + `
export class ClockGate extends ReminderGate {
  async fetch(request) {
    const clock = Number(request.headers.get('Test-Now'));
    if (Number.isFinite(clock) && clock > 0) Date.now = () => clock;
    if (new URL(request.url).pathname === '/inspect') {
      return Response.json({
        reservations: this.ctx.storage.sql.exec('SELECT * FROM reservations').toArray(),
        control: this.ctx.storage.sql.exec('SELECT * FROM control').toArray(),
        seen: this.ctx.storage.sql.exec('SELECT * FROM seen_updates').toArray()
      });
    }
    if (new URL(request.url).pathname === '/alarm') {
      await this.alarm();
      return Response.json({
        reservations: this.ctx.storage.sql.exec('SELECT * FROM reservations').toArray(),
        control: this.ctx.storage.sql.exec('SELECT * FROM control').toArray(),
        seen: this.ctx.storage.sql.exec('SELECT * FROM seen_updates').toArray()
      });
    }
    return super.fetch(request);
  }
}`;
  const { mf, sends } = runtime(t, {
    scriptPath: undefined,
    script,
    durableObjects: { REMINDER_GATE: { className: 'ClockGate', useSQLite: true } }
  });
  const namespace = await mf.getDurableObjectNamespace('REMINDER_GATE');
  const stub = namespace.get(namespace.idFromName('webhook-clock-test'));

  const baseMs = 1_800_000_000_000;
  const cmd = (nowMs, payload) => stub.fetch('https://gate/command', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Test-Now': String(nowMs) },
    body: JSON.stringify(payload)
  });
  const reserve = (nowMs, index = 0) => stub.fetch('https://gate/reserve', {
    method: 'POST',
    headers: { 'Test-Now': String(nowMs) },
    body: index.toString(16).padStart(64, '0')
  });
  const inspect = nowMs => stub.fetch('https://gate/inspect', { headers: { 'Test-Now': String(nowMs) } }).then(r => r.json());

  // 1. /sleep 30m arriving 2 minutes late anchors expiry to messageDate + 30m, NOT now + 30m.
  const t1 = baseMs + 120_000;
  const first = await cmd(t1, { updateId: 100, messageId: 100, messageDate: baseMs / 1000, command: 'sleep', durationMs: 30 * 60_000, invalidUsage: false });
  assert.equal((await first.json()).code, 'sleeping');
  let state = await inspect(t1);
  assert.equal(state.control.find(c => c.key === 'sleep_until').value, baseMs + 30 * 60_000);
  assert.equal(sends.length, 1);

  // 2. Duplicate retry of updateId 100 later does NOT extend sleep_until or send a duplicate reply.
  const t2 = t1 + 60_000;
  const dup = await cmd(t2, { updateId: 100, messageId: 100, messageDate: baseMs / 1000, command: 'sleep', durationMs: 30 * 60_000, invalidUsage: false });
  assert.equal((await dup.json()).code, 'duplicate');
  state = await inspect(t2);
  assert.equal(state.control.find(c => c.key === 'sleep_until').value, baseMs + 30 * 60_000);
  assert.equal(sends.length, 1);

  // 3. Rapid same-second /wake after /sleep with strictly higher updateId and messageId succeeds.
  const wake = await cmd(t2, { updateId: 101, messageId: 101, messageDate: Math.floor(t2 / 1000), command: 'wake', durationMs: 0, invalidUsage: false });
  assert.equal((await wake.json()).code, 'woke');
  assert.equal(sends.length, 2);

  // 4. Delayed older /sleep 8h arriving after /wake cannot override /wake.
  const delayedSleep = await cmd(t2 + 1000, { updateId: 99, messageId: 99, messageDate: Math.floor(t2 / 1000), command: 'sleep', durationMs: 8 * 3_600_000, invalidUsage: false });
  assert.equal((await delayedSleep.json()).code, 'stale');
  assert.equal((await reserve(t2 + 1000, 1)).status, 200);
  assert.equal(sends.length, 3);

  // 5. Newer /sleep 1h succeeds, and delayed older /wake cannot undo it.
  const t3 = t2 + 10_000;
  const newSleep = await cmd(t3, { updateId: 102, messageId: 102, messageDate: Math.floor(t3 / 1000), command: 'sleep', durationMs: 3_600_000, invalidUsage: false });
  assert.equal((await newSleep.json()).code, 'sleeping');
  const delayedWake = await cmd(t3 + 1000, { updateId: 103, messageId: 98, messageDate: Math.floor(t3 / 1000) - 1, command: 'wake', durationMs: 0, invalidUsage: false });
  assert.equal((await delayedWake.json()).code, 'stale');
  assert.equal((await reserve(t3 + 1000, 2)).status, 503);

  // 6. Stale /sleep older than 5 minutes is rejected even with a brand-new updateId.
  const t4 = t3 + 20_000;
  const tooOld = await cmd(t4, { updateId: 104, messageId: 104, messageDate: Math.floor((t4 - 301_000) / 1000), command: 'sleep', durationMs: 2 * 3_600_000, invalidUsage: false });
  assert.equal((await tooOld.json()).code, 'stale');

  // 7. Alarm after 1h clears expired sleep_until while keeping the active 24h reservation intact.
  const afterSleep = t3 + 3_600_000;
  const alarmRes = await stub.fetch('https://gate/alarm', { headers: { 'Test-Now': String(afterSleep) } }).then(r => r.json());
  assert.equal(alarmRes.control.some(c => c.key === 'sleep_until'), false);
  assert.equal(alarmRes.reservations.length, 1);
  assert.equal((await reserve(afterSleep, 3)).status, 200);

  // 8. Telegram random update_id reset after >7 days of inactivity still accepts newer message_id/date.
  const weekLater = afterSleep + 8 * 86_400_000;
  const resetUpdateId = await cmd(weekLater, { updateId: 12, messageId: 105, messageDate: Math.floor(weekLater / 1000), command: 'sleep', durationMs: 3_600_000, invalidUsage: false });
  assert.equal((await resetUpdateId.json()).code, 'sleeping');
  assert.equal((await reserve(weekLater, 4)).status, 503);
});

test('sleep state persists across runtime restart and concurrent /sleep + /remind burst stays atomic', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'cs50-sleep-test-'));
  const first = runtime(t, { resourcePersistencePath: directory });
  const results = await Promise.all([
    first.webhook(ownerUpdate(200, '/sleep 2h')),
    ...Array.from({ length: 10 }, (_, idx) => first.send(`198.51.100.${idx}`))
  ]);
  const reminderResults = results.slice(1);
  const firstSends = reminderResults.filter(r => r.status === 200).length;
  // Regardless of ordering between /sleep and concurrent /remind calls, at most 5 reminders can send.
  assert.ok(firstSends <= 5);
  assert.equal(first.sends.length, firstSends + 1);
  assert.equal((await first.send('203.0.113.10')).status, 503);
  await first.stop();

  const second = runtime(t, { resourcePersistencePath: directory });
  assert.equal((await second.send('203.0.113.11')).status, 503);
  await second.webhook(ownerUpdate(201, '/wake'));
  const afterWake = await second.send('203.0.113.11');
  assert.equal(afterWake.status, firstSends < 5 ? 200 : 429);
  assert.equal(firstSends + (afterWake.status === 200 ? 1 : 0) <= 5, true);
  await second.stop();
  await rm(directory, { recursive: true, force: true });
});
