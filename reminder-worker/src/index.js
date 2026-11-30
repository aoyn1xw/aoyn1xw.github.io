const DAY = 86_400_000;
const GLOBAL_LIMIT = 5;
const DEFAULT_SLEEP_MS = 8 * 60 * 60 * 1000;
const MIN_SLEEP_MS = 5 * 60 * 1000;
const MAX_SLEEP_MS = 7 * DAY;
const MAX_WEBHOOK_BYTES = 16 * 1024;
const MAX_COMMAND_AGE_MS = 5 * 60 * 1000;
const MESSAGE = 'Hey Erdi, your CS50x problem sets miss you. Open Harvard’s CS50x and take one small step today. You’ve got this!';
const USAGE_MESSAGE = 'Usage:\n/sleep [duration] (5m to 7d, default 8h)\n/wake\n/status';

function reply(status, code, retryAfter) {
  return Response.json({ code }, {
    status,
    headers: {
      'Cache-Control': 'no-store',
      ...(retryAfter ? { 'Retry-After': String(retryAfter) } : {})
    }
  });
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function timingSafeEqualText(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  const encoder = new TextEncoder();
  const [providedHash, expectedHash] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(provided)),
    crypto.subtle.digest('SHA-256', encoder.encode(expected))
  ]);
  return crypto.subtle.timingSafeEqual(providedHash, expectedHash);
}

async function readBoundedBody(request, maxBytes) {
  const declared = request.headers.get('Content-Length');
  if (declared !== null) {
    const length = Number(declared);
    if (!Number.isFinite(length) || length < 0) return { ok: false, status: 400, code: 'invalid' };
    if (length > maxBytes) return { ok: false, status: 413, code: 'payload_too_large' };
  }
  if (!request.body) return { ok: true, text: '' };

  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return { ok: false, status: 413, code: 'payload_too_large' };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, status: 400, code: 'invalid' };
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: new TextDecoder().decode(combined) };
}

function parseSleepDuration(arg) {
  const trimmed = arg.trim();
  if (!trimmed) return { ok: true, durationMs: DEFAULT_SLEEP_MS };
  const match = /^(\d+)\s*([mhd])$/i.exec(trimmed);
  if (!match) return { ok: false };
  const amount = Number(match[1]);
  const unit = match[2].toLowerCase();
  const multiplier = unit === 'm' ? 60_000 : unit === 'h' ? 3_600_000 : DAY;
  const durationMs = amount * multiplier;
  if (!Number.isSafeInteger(durationMs) || durationMs < MIN_SLEEP_MS || durationMs > MAX_SLEEP_MS) {
    return { ok: false };
  }
  return { ok: true, durationMs };
}

function parseOwnerCommand(text) {
  const match = /^\/([a-zA-Z]+)(?:@[A-Za-z0-9_]+)?(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!match) return null;
  const name = match[1].toLowerCase();
  const arg = (match[2] ?? '').trim();

  if (name === 'sleep') {
    if (arg.toLowerCase() === 'off') return { command: 'wake', invalidUsage: false };
    const parsed = parseSleepDuration(arg);
    return parsed.ok
      ? { command: 'sleep', durationMs: parsed.durationMs, invalidUsage: false }
      : { command: 'sleep', durationMs: 0, invalidUsage: true };
  }
  if (name === 'wake') {
    return { command: 'wake', durationMs: 0, invalidUsage: arg !== '' };
  }
  if (name === 'status') {
    return { command: 'status', durationMs: 0, invalidUsage: arg !== '' };
  }
  return null;
}

function formatDurationShort(ms) {
  const totalMinutes = Math.max(1, Math.ceil(ms / 60_000));
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes === 0 ? `${hours}h` : `${hours}h ${minutes}m`;
}

function formatBerlinTimestamp(epochMs) {
  try {
    const formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Berlin',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
    return `${formatter.format(new Date(epochMs))} (Europe/Berlin)`;
  } catch {
    return new Date(epochMs).toISOString();
  }
}

async function sendTelegramMessage(env, text) {
  const result = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text }),
    signal: AbortSignal.timeout(8000),
    redirect: 'manual'
  });
  if (!result.ok) throw new Error('telegram_http_error');
  const body = await result.json();
  if (!body || body.ok !== true) throw new Error('telegram_rejected');
}

// One fixed object for this entire feature: never shard by visitor or origin.
export class ReminderGate {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS reservations (visitor TEXT PRIMARY KEY, expires INTEGER NOT NULL)');
    ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS control (key TEXT PRIMARY KEY, value INTEGER NOT NULL)');
    ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS seen_updates (update_id INTEGER PRIMARY KEY, seen_at INTEGER NOT NULL)');
  }

  pruneExpired(sql, now) {
    sql.exec('DELETE FROM reservations WHERE expires <= ?', now);
    sql.exec("DELETE FROM control WHERE key = 'sleep_until' AND value <= ?", now);
    sql.exec('DELETE FROM seen_updates WHERE seen_at <= ?', now - DAY);
  }

  getControl(sql, key) {
    return sql.exec('SELECT value FROM control WHERE key = ?', key).toArray()[0]?.value ?? 0;
  }

  setControl(sql, key, value) {
    sql.exec('INSERT OR REPLACE INTO control (key, value) VALUES (?, ?)', key, value);
  }

  async scheduleNextAlarm() {
    const sql = this.ctx.storage.sql;
    const nextReservation = sql.exec('SELECT MIN(expires) AS ts FROM reservations').one().ts;
    const sleepUntil = this.getControl(sql, 'sleep_until') || null;
    const nextSeenCleanup = sql.exec('SELECT MIN(seen_at) + ? AS ts FROM seen_updates', DAY).one().ts;
    const candidates = [nextReservation, sleepUntil, nextSeenCleanup].filter(
      ts => typeof ts === 'number' && ts > 0
    );
    if (candidates.length > 0) {
      await this.ctx.storage.setAlarm(Math.min(...candidates));
    } else {
      await this.ctx.storage.deleteAlarm();
    }
  }

  async fetch(request) {
    const { pathname } = new URL(request.url);
    if (request.method !== 'POST') return reply(405, 'method_not_allowed');
    if (pathname === '/command') return this.handleCommand(request);
    if (pathname === '/reserve') return this.handleReserve(request);
    return reply(404, 'not_found');
  }

  async handleReserve(request) {
    const visitor = await request.text();
    if (!/^[a-f0-9]{64}$/.test(visitor)) return reply(400, 'invalid');
    const now = Date.now();
    const reservation = this.ctx.storage.transactionSync(() => {
      const sql = this.ctx.storage.sql;
      this.pruneExpired(sql, now);
      const sleepUntil = this.getControl(sql, 'sleep_until');
      if (sleepUntil > now) return { code: 'paused' };
      const previous = sql.exec('SELECT expires FROM reservations WHERE visitor = ?', visitor).toArray()[0];
      if (previous) return { code: 'visitor_cooldown', until: previous.expires };
      const rows = sql.exec('SELECT expires FROM reservations ORDER BY expires').toArray();
      if (rows.length >= GLOBAL_LIMIT) return { code: 'daily_limit', until: rows[0].expires };
      sql.exec('INSERT INTO reservations (visitor, expires) VALUES (?, ?)', visitor, now + DAY);
      return { code: 'reserved' };
    });
    if (reservation.code === 'paused') {
      return reply(503, 'paused');
    }
    if (reservation.code !== 'reserved') {
      return reply(429, reservation.code, Math.max(1, Math.ceil((reservation.until - now) / 1000)));
    }
    // Persist before external I/O. Never refund uncertain/failed sends or retry Telegram.
    await this.scheduleNextAlarm();
    await this.ctx.storage.sync();
    try {
      await sendTelegramMessage(this.env, MESSAGE);
      return reply(200, 'sent', 86400);
    } catch {
      return reply(502, 'delivery_failed', 86400);
    }
  }

  async handleCommand(request) {
    let payload;
    try {
      payload = await request.json();
    } catch {
      return reply(400, 'invalid');
    }
    if (
      !isPlainObject(payload) ||
      !Number.isSafeInteger(payload.updateId) ||
      !Number.isSafeInteger(payload.messageId) ||
      !Number.isSafeInteger(payload.messageDate)
    ) {
      return reply(400, 'invalid');
    }

    const now = Date.now();
    const messageDateMs = payload.messageDate * 1000;
    const outcome = this.ctx.storage.transactionSync(() => {
      const sql = this.ctx.storage.sql;
      this.pruneExpired(sql, now);

      const seen = sql.exec('SELECT 1 FROM seen_updates WHERE update_id = ?', payload.updateId).toArray()[0];
      if (seen) return { code: 'duplicate' };
      sql.exec('INSERT INTO seen_updates (update_id, seen_at) VALUES (?, ?)', payload.updateId, now);

      if (payload.command === 'status') {
        if (payload.invalidUsage) return { code: 'usage' };
        const sleepUntil = this.getControl(sql, 'sleep_until');
        const rows = sql.exec('SELECT expires FROM reservations ORDER BY expires').toArray();
        return {
          code: 'status',
          sleepUntil,
          used: rows.length,
          nextReset: rows[0]?.expires ?? 0
        };
      }

      if (payload.invalidUsage) return { code: 'usage' };
      if (now - messageDateMs > MAX_COMMAND_AGE_MS) return { code: 'stale' };

      const lastMessageId = this.getControl(sql, 'last_mutating_message_id');
      const lastDate = this.getControl(sql, 'last_mutating_date');
      if (payload.messageId <= lastMessageId || payload.messageDate < lastDate) {
        return { code: 'stale' };
      }

      // Telegram resets update_id randomly after >=7 days of inactivity, so order
      // mutating commands by the private chat's monotonic message_id and date while
      // keeping seen_updates for webhook delivery deduplication.
      this.setControl(sql, 'last_mutating_message_id', payload.messageId);
      this.setControl(sql, 'last_mutating_date', payload.messageDate);

      if (payload.command === 'wake') {
        const wasPaused = this.getControl(sql, 'sleep_until') > now;
        sql.exec("DELETE FROM control WHERE key = 'sleep_until'");
        return { code: 'woke', wasPaused };
      }

      if (payload.command === 'sleep') {
        const anchor = Math.min(now, messageDateMs);
        const targetUntil = anchor + payload.durationMs;
        if (targetUntil <= now) return { code: 'expired_in_transit' };
        this.setControl(sql, 'sleep_until', targetUntil);
        return { code: 'sleeping', until: targetUntil };
      }

      return { code: 'ignored' };
    });

    await this.scheduleNextAlarm();
    await this.ctx.storage.sync();

    if (
      outcome.code === 'duplicate' ||
      outcome.code === 'stale' ||
      outcome.code === 'expired_in_transit' ||
      outcome.code === 'ignored'
    ) {
      return reply(200, outcome.code);
    }

    let text = USAGE_MESSAGE;
    if (outcome.code === 'sleeping') {
      text = `CS50x reminders paused for ${formatDurationShort(outcome.until - now)} (until ${formatBerlinTimestamp(outcome.until)}).`;
    } else if (outcome.code === 'woke') {
      text = outcome.wasPaused ? 'CS50x reminders resumed.' : 'CS50x reminders are already active.';
    } else if (outcome.code === 'status') {
      const lines = [
        outcome.sleepUntil > now
          ? `State: Paused for ${formatDurationShort(outcome.sleepUntil - now)} (until ${formatBerlinTimestamp(outcome.sleepUntil)})`
          : 'State: Active',
        `Rolling 24h usage: ${outcome.used}/${GLOBAL_LIMIT}`
      ];
      if (outcome.nextReset > now) {
        lines.push(`Next slot opens: ${formatDurationShort(outcome.nextReset - now)} (${formatBerlinTimestamp(outcome.nextReset)})`);
      }
      text = lines.join('\n');
    }

    try {
      await sendTelegramMessage(this.env, text);
    } catch {
      /* State change is already committed; avoid returning 5xx to prevent Telegram retries. */
    }
    return reply(200, outcome.code);
  }

  async alarm() {
    const now = Date.now();
    this.pruneExpired(this.ctx.storage.sql, now);
    await this.scheduleNextAlarm();
  }
}

async function handleTelegramWebhook(request, env, url) {
  if (url.search) return reply(404, 'not_found');
  if (request.method !== 'POST') {
    const response = reply(405, 'method_not_allowed');
    response.headers.set('Allow', 'POST');
    return response;
  }
  if (
    !env.TELEGRAM_WEBHOOK_SECRET ||
    !env.TELEGRAM_BOT_TOKEN ||
    !env.TELEGRAM_CHAT_ID ||
    !env.REMINDER_GATE
  ) {
    return reply(503, 'unavailable');
  }
  const token = request.headers.get('X-Telegram-Bot-Api-Secret-Token');
  if (!(await timingSafeEqualText(token, env.TELEGRAM_WEBHOOK_SECRET))) {
    return reply(403, 'forbidden');
  }

  const body = await readBoundedBody(request, MAX_WEBHOOK_BYTES);
  if (!body.ok) return reply(body.status, body.code);

  let update;
  try {
    update = JSON.parse(body.text);
  } catch {
    return reply(400, 'invalid');
  }
  if (!isPlainObject(update) || !Number.isSafeInteger(update.update_id) || update.update_id < 0) {
    return reply(400, 'invalid');
  }

  const message = update.message;
  if (
    !isPlainObject(message) ||
    message.chat?.type !== 'private' ||
    message.from?.is_bot === true ||
    typeof message.text !== 'string' ||
    !Number.isSafeInteger(message.message_id) ||
    message.message_id <= 0 ||
    !Number.isSafeInteger(message.date) ||
    message.date <= 0 ||
    message.chat?.id == null ||
    message.from?.id == null
  ) {
    return reply(200, 'ignored');
  }

  const expectedChat = String(env.TELEGRAM_CHAT_ID);
  const [chatMatch, fromMatch] = await Promise.all([
    timingSafeEqualText(String(message.chat.id), expectedChat),
    timingSafeEqualText(String(message.from.id), expectedChat)
  ]);
  if (!chatMatch || !fromMatch) return reply(200, 'ignored');

  const parsed = parseOwnerCommand(message.text);
  if (!parsed) return reply(200, 'ignored');

  try {
    const gate = env.REMINDER_GATE.getByName('cs50-reminder-global-v1');
    return await gate.fetch('https://gate/command', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        updateId: update.update_id,
        messageId: message.message_id,
        messageDate: message.date,
        command: parsed.command,
        durationMs: parsed.durationMs,
        invalidUsage: parsed.invalidUsage
      })
    });
  } catch {
    return reply(503, 'unavailable');
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/telegram-webhook') {
      return handleTelegramWebhook(request, env, url);
    }

    const origin = request.headers.get('Origin');
    const allowed = (env.ALLOWED_ORIGINS || '').split(',').map(value => value.trim()).filter(Boolean);
    if (!origin || !allowed.includes(origin)) return reply(403, 'forbidden');
    const cors = response => {
      const headers = new Headers(response.headers);
      headers.set('Access-Control-Allow-Origin', origin);
      headers.set('Vary', 'Origin');
      headers.set('Access-Control-Expose-Headers', 'Retry-After');
      return new Response(response.body, { status: response.status, headers });
    };
    if (url.pathname !== '/remind' || url.search) return cors(reply(404, 'not_found'));
    if (request.method === 'OPTIONS') {
      const requestedHeaders = (request.headers.get('Access-Control-Request-Headers') || '')
        .toLowerCase()
        .split(',')
        .map(value => value.trim())
        .filter(Boolean);
      if (
        request.headers.get('Access-Control-Request-Method') !== 'POST' ||
        requestedHeaders.some(value => value !== 'x-cs50-reminder')
      ) {
        return cors(reply(403, 'forbidden'));
      }
      return cors(new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Methods': 'POST',
          'Access-Control-Allow-Headers': 'X-CS50-Reminder',
          'Access-Control-Max-Age': '600',
          'Cache-Control': 'no-store'
        }
      }));
    }
    if (request.method !== 'POST') {
      const response = reply(405, 'method_not_allowed');
      response.headers.set('Allow', 'POST, OPTIONS');
      return cors(response);
    }
    if (request.headers.get('X-CS50-Reminder') !== '1') return cors(reply(400, 'invalid'));
    const declaredLength = request.headers.get('Content-Length');
    if (declaredLength !== null && declaredLength.trim() !== '0') return cors(reply(400, 'invalid'));
    if (request.body) {
      const reader = request.body.getReader();
      const { done } = await reader.read();
      await reader.cancel();
      if (!done) return cors(reply(400, 'invalid'));
    }
    // CF supplies this header at the edge. Never fall back to client-controlled X-Forwarded-For.
    const ip = request.headers.get('CF-Connecting-IP');
    if (!ip || !env.VISITOR_HASH_SECRET || !env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID || !env.REMINDER_GATE) {
      return cors(reply(503, 'unavailable'));
    }
    try {
      const encoder = new TextEncoder();
      const key = await crypto.subtle.importKey(
        'raw',
        encoder.encode(env.VISITOR_HASH_SECRET),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign']
      );
      const digest = await crypto.subtle.sign('HMAC', key, encoder.encode(ip));
      const visitor = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
      const gate = env.REMINDER_GATE.getByName('cs50-reminder-global-v1');
      return cors(await gate.fetch('https://gate/reserve', { method: 'POST', body: visitor }));
    } catch {
      return cors(reply(503, 'unavailable'));
    }
  }
};
