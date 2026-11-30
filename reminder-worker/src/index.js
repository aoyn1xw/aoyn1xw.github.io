const DAY = 86_400_000;
const MESSAGE = 'Hey Erdi, your CS50x problem sets miss you. Open Harvard’s CS50x and take one small step today. You’ve got this!';

function reply(status, code, retryAfter) {
  return Response.json({ code }, { status, headers: {
    'Cache-Control': 'no-store',
    ...(retryAfter ? { 'Retry-After': String(retryAfter) } : {})
  } });
}

// One fixed object for this entire feature: never shard by visitor or origin.
export class ReminderGate {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS reservations (visitor TEXT PRIMARY KEY, expires INTEGER NOT NULL)');
  }

  async fetch(request) {
    const visitor = await request.text();
    if (request.method !== 'POST' || !/^[a-f0-9]{64}$/.test(visitor)) return reply(400, 'invalid');
    const now = Date.now();
    const reservation = this.ctx.storage.transactionSync(() => {
      const sql = this.ctx.storage.sql;
      sql.exec('DELETE FROM reservations WHERE expires <= ?', now);
      const previous = sql.exec('SELECT expires FROM reservations WHERE visitor = ?', visitor).toArray()[0];
      if (previous) return { code: 'visitor_cooldown', until: previous.expires };
      const rows = sql.exec('SELECT expires FROM reservations ORDER BY expires').toArray();
      if (rows.length >= 5) return { code: 'daily_limit', until: rows[0].expires };
      sql.exec('INSERT INTO reservations (visitor, expires) VALUES (?, ?)', visitor, now + DAY);
      return { code: 'reserved' };
    });
    if (reservation.code !== 'reserved') {
      return reply(429, reservation.code, Math.max(1, Math.ceil((reservation.until - now) / 1000)));
    }
    // Persist before external I/O. Never refund uncertain/failed sends or retry Telegram.
    await this.ctx.storage.setAlarm(this.ctx.storage.sql.exec('SELECT MIN(expires) AS expires FROM reservations').one().expires);
    await this.ctx.storage.sync();
    try {
      const result = await fetch(`https://api.telegram.org/bot${this.env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: this.env.TELEGRAM_CHAT_ID, text: MESSAGE }),
        signal: AbortSignal.timeout(8000),
        redirect: 'manual'
      });
      if (!result.ok || (await result.json()).ok !== true) return reply(502, 'delivery_failed', 86400);
      return reply(200, 'sent', 86400);
    } catch {
      return reply(502, 'delivery_failed', 86400);
    }
  }

  async alarm() {
    this.ctx.storage.sql.exec('DELETE FROM reservations WHERE expires <= ?', Date.now());
    const next = this.ctx.storage.sql.exec('SELECT MIN(expires) AS expires FROM reservations').one().expires;
    if (next) await this.ctx.storage.setAlarm(next);
  }
}

export default {
  async fetch(request, env) {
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
    const url = new URL(request.url);
    if (url.pathname !== '/remind' || url.search) return cors(reply(404, 'not_found'));
    if (request.method === 'OPTIONS') {
      const requestedHeaders = (request.headers.get('Access-Control-Request-Headers') || '').toLowerCase().split(',').map(value => value.trim()).filter(Boolean);
      if (request.headers.get('Access-Control-Request-Method') !== 'POST' || requestedHeaders.some(value => value !== 'x-cs50-reminder')) return cors(reply(403, 'forbidden'));
      return cors(new Response(null, { status: 204, headers: {
        'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'X-CS50-Reminder', 'Cache-Control': 'no-store'
      } }));
    }
    if (request.method !== 'POST') {
      const response = reply(405, 'method_not_allowed');
      response.headers.set('Allow', 'POST, OPTIONS');
      return cors(response);
    }
    if (request.headers.get('X-CS50-Reminder') !== '1') return cors(reply(400, 'invalid'));
    if (request.body) {
      const reader = request.body.getReader();
      const { done } = await reader.read();
      await reader.cancel();
      if (!done) return cors(reply(400, 'invalid'));
    }
    // CF supplies this header at the edge. Never fall back to client-controlled X-Forwarded-For.
    const ip = request.headers.get('CF-Connecting-IP');
    if (!ip || !env.VISITOR_HASH_SECRET || !env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID || !env.REMINDER_GATE) return cors(reply(503, 'unavailable'));
    try {
      const encoder = new TextEncoder();
      const key = await crypto.subtle.importKey('raw', encoder.encode(env.VISITOR_HASH_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
      const digest = await crypto.subtle.sign('HMAC', key, encoder.encode(ip));
      const visitor = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
      const gate = env.REMINDER_GATE.getByName('cs50-reminder-global-v1');
      return cors(await gate.fetch('https://gate/reserve', { method: 'POST', body: visitor }));
    } catch {
      return cors(reply(503, 'unavailable'));
    }
  }
};
