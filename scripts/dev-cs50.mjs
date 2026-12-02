// Local-only runtime. Every outbound request is mocked; this cannot contact Telegram.
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { reminderCompatibilityDate } from './reminder-runtime.mjs';
const mf = new Miniflare(convertV4MiniflareOptions({
  modules: true,
  scriptPath: 'reminder-worker/src/index.js',
  compatibilityDate: reminderCompatibilityDate,
  host: '127.0.0.1', port: 8787,
  bindings: {
    ALLOWED_ORIGINS: 'http://localhost:3000,http://127.0.0.1:3000',
    TELEGRAM_BOT_TOKEN: 'dummy', TELEGRAM_CHAT_ID: 'dummy', VISITOR_HASH_SECRET: 'local-only-dummy-hash-secret'
  },
  durableObjects: { REMINDER_GATE: { className: 'ReminderGate', useSQLite: true } },
  outboundService: () => Response.json({ ok: true })
}));
console.log(`Mock reminder service: ${await mf.ready}remind`);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => { await mf.dispose(); process.exit(0); });
