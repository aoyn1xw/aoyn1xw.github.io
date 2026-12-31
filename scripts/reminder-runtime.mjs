import { readFileSync } from 'node:fs';

// Keep local development and runtime tests on the production compatibility date.
const config = readFileSync(new URL('../reminder-worker/wrangler.toml', import.meta.url), 'utf8');
const match = /^compatibility_date\s*=\s*"(\d{4}-\d{2}-\d{2})"\s*$/m.exec(config);
if (!match) throw new Error('Reminder Worker compatibility_date is missing or invalid');
export const reminderCompatibilityDate = match[1];
