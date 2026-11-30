<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';

type ReminderState =
  | 'unconfigured'
  | 'idle'
  | 'loading'
  | 'success'
  | 'cooldown'
  | 'paused'
  | 'error';

const DAY_MS = 86_400_000;
const PAUSE_DEBOUNCE_MS = 15_000;

const endpoint = ref('');
const ready = ref(false);
const state = ref<ReminderState>('unconfigured');
const message = ref('Reminders are not configured yet.');
const until = ref(0);
const cooldownTotal = ref(0);
const pauseGuardUntil = ref(0);
const now = ref(0);
let timer: ReturnType<typeof setInterval> | undefined;
let controller: AbortController | undefined;

const disabled = computed(
  () =>
    !ready.value ||
    !endpoint.value ||
    state.value === 'loading' ||
    until.value > now.value ||
    pauseGuardUntil.value > now.value
);

const buttonLabel = computed(() => {
  switch (state.value) {
    case 'loading':
      return 'Sending nudge…';
    case 'success':
      return 'Nudge sent';
    case 'cooldown':
      return 'On cooldown';
    case 'paused':
      return pauseGuardUntil.value > now.value ? 'Reminders paused' : 'Remind me to finish CS50x';
    default:
      return 'Remind me to finish CS50x';
  }
});

const buttonGlyph = computed(() => {
  switch (state.value) {
    case 'loading':
      return '…';
    case 'success':
      return '✓';
    case 'cooldown':
    case 'paused':
      return '‖';
    case 'error':
      return '!';
    case 'unconfigured':
      return '—';
    default:
      return '→';
  }
});

const showCooldown = computed(() => until.value > now.value && state.value !== 'paused');

const progressRatio = computed(() => {
  if (!showCooldown.value || cooldownTotal.value <= 0) return 0;
  return Math.max(0, Math.min(1, (until.value - now.value) / cooldownTotal.value));
});

function formatCooldown(ms: number): string {
  if (ms < 60_000) return 'under a minute';
  const totalMinutes = Math.ceil(ms / 60_000);
  if (totalMinutes < 60) {
    return totalMinutes === 1 ? '1 minute' : `${totalMinutes} minutes`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const rem = totalMinutes % 60;
  if (rem === 0) {
    return hours === 1 ? '1 hour' : `${hours} hours`;
  }
  return `${hours}h ${rem}m`;
}

function stopTimer() {
  if (timer) {
    clearInterval(timer);
    timer = undefined;
  }
}

function tick() {
  const current = Date.now();
  now.value = current;
  if (until.value && current >= until.value) {
    until.value = 0;
    cooldownTotal.value = 0;
    state.value = 'idle';
    message.value = 'Ready for another gentle nudge.';
  }
  if (pauseGuardUntil.value && current >= pauseGuardUntil.value) {
    pauseGuardUntil.value = 0;
  }
  if (until.value <= current && pauseGuardUntil.value <= current) {
    stopTimer();
  }
}

function ensureTimer() {
  if (timer) return;
  timer = setInterval(tick, 1000);
}

onMounted(async () => {
  now.value = Date.now();
  try {
    const response = await fetch('/cs50-reminder.json', { signal: AbortSignal.timeout(5000) });
    if (!response.ok) return;
    const config = await response.json().catch(() => null);
    if (!config?.endpoint) return;
    const url = new URL(config.endpoint);
    if (
      url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))
    ) {
      return;
    }
    endpoint.value = url.href;
    state.value = 'idle';
    message.value = 'One nudge per visitor every 24 hours; five total every 24 hours.';
  } catch {
    /* The portfolio works without the optional service. */
  } finally {
    ready.value = true;
  }
});

onBeforeUnmount(() => {
  stopTimer();
  controller?.abort();
});

function applyCooldown(durationMs: number) {
  until.value = now.value + durationMs;
  cooldownTotal.value = durationMs;
  ensureTimer();
}

async function remind() {
  if (disabled.value) return;
  state.value = 'loading';
  message.value = 'Sending a gentle nudge…';
  pauseGuardUntil.value = 0;
  controller = new AbortController();
  const timeout = setTimeout(() => controller?.abort(), 12_000);
  try {
    const response = await fetch(endpoint.value, {
      method: 'POST',
      headers: { 'X-CS50-Reminder': '1' },
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: controller.signal
    });
    const data = await response.json().catch(() => null);
    now.value = Date.now();
    const retry = Number(response.headers.get('Retry-After'));
    const retryMs = Number.isFinite(retry) && retry > 0 ? retry * 1000 : 0;

    if (response.ok && data?.code === 'sent') {
      state.value = 'success';
      message.value = 'Nudge sent! My CS50x problem sets have been notified.';
      applyCooldown(retryMs || DAY_MS);
    } else if (response.status === 503 && data?.code === 'paused') {
      state.value = 'paused';
      message.value = 'Reminders are paused right now. Please check back later.';
      until.value = 0;
      cooldownTotal.value = 0;
      pauseGuardUntil.value = now.value + PAUSE_DEBOUNCE_MS;
      ensureTimer();
    } else if (response.status === 429) {
      state.value = 'cooldown';
      message.value =
        data?.code === 'daily_limit'
          ? 'The daily nudge budget is used up.'
          : 'You’ve already nudged me. Give me time to study!';
      applyCooldown(retryMs || DAY_MS);
    } else {
      state.value = 'error';
      message.value = 'Could not confirm delivery. Please try again later.';
      if (retryMs) applyCooldown(retryMs);
    }
  } catch {
    now.value = Date.now();
    state.value = 'error';
    message.value = 'Could not reach the reminder service. Please try again later.';
  } finally {
    clearTimeout(timeout);
  }
}
</script>

<template>
  <section id="cs50" class="section reminder" aria-labelledby="cs50-title">
    <h2 id="cs50-title" class="section-title">Bully me into finishing CS50x</h2>
    <p class="reminder-lead">
      I’m working through Harvard’s CS50x. Send an anonymous, playful reminder to my Telegram. No
      message or account needed.
    </p>
    <div class="reminder-panel" :data-state="state">
      <button
        type="button"
        class="reminder-button"
        :disabled="disabled"
        :aria-busy="state === 'loading'"
        aria-describedby="cs50-status"
        @click="remind"
      >
        <span>{{ buttonLabel }}</span>
        <span class="reminder-glyph" aria-hidden="true">{{ buttonGlyph }}</span>
      </button>
      <p id="cs50-status" class="reminder-status" role="status" aria-live="polite" aria-atomic="true">
        <span class="reminder-dot" aria-hidden="true" />
        <span>
          {{ message }}<template v-if="showCooldown"> Try again in {{ formatCooldown(until - now) }}.</template>
        </span>
      </p>
      <div
        v-if="showCooldown"
        class="reminder-progress"
        aria-hidden="true"
        :style="{ transform: `scaleX(${progressRatio})` }"
      />
    </div>
    <noscript><p class="reminder-lead">Enable JavaScript to send a reminder.</p></noscript>
    <a class="reminder-privacy" href="/privacy/">
      How reminders handle data <span class="ext" aria-hidden="true">→</span>
    </a>
  </section>
</template>

<style scoped>
.reminder-lead {
  margin-top: 14px;
  max-width: 58ch;
  font-size: var(--text-sm);
  color: var(--color-muted);
}

.reminder-panel {
  position: relative;
  margin-top: 18px;
  padding: 16px;
  border: var(--rule) solid var(--color-border);
  background: var(--color-surface);
  overflow: hidden;
  transition: border-color var(--duration-medium) var(--ease-out);
}

.reminder-panel[data-state='loading']::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 1px;
  background: var(--color-accent);
  transform-origin: left center;
  animation: reminder-sweep 1.2s var(--ease-in-out) infinite;
}

.reminder-button {
  display: inline-flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  min-height: 44px;
  max-width: 100%;
  padding: 10px 14px;
  text-align: left;
  border: var(--rule) solid var(--color-accent);
  background: transparent;
  color: var(--color-fg);
  font-size: var(--text-sm);
  transition:
    border-color var(--duration-fast) var(--ease-out),
    background-color var(--duration-fast) var(--ease-out),
    color var(--duration-fast) var(--ease-out),
    transform var(--duration-fast) var(--ease-out);
}

.reminder-glyph {
  flex: 0 0 auto;
  color: var(--color-accent);
  transition: transform var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out);
}

.reminder-button:hover:enabled {
  background: var(--color-surface-hover);
}

.reminder-button:hover:enabled .reminder-glyph {
  transform: translateX(2px);
}

.reminder-button:active:enabled {
  transform: translateY(1px);
}

.reminder-button:disabled {
  border-color: var(--color-border-subtle);
  color: var(--color-dim);
  cursor: default;
}

.reminder-button:disabled .reminder-glyph {
  color: var(--color-dim);
}

.reminder-panel[data-state='loading'] .reminder-button:disabled {
  border-color: var(--color-accent-dim);
  color: var(--color-muted);
  cursor: wait;
}

.reminder-panel[data-state='loading'] .reminder-glyph {
  color: var(--color-accent);
}

.reminder-panel[data-state='success'] .reminder-button:disabled {
  border-color: var(--color-success);
  color: var(--color-fg);
}

.reminder-panel[data-state='success'] .reminder-glyph {
  color: var(--color-success);
}

.reminder-panel[data-state='paused'] .reminder-button:disabled,
.reminder-panel[data-state='cooldown'] .reminder-button:disabled {
  border-color: var(--color-border);
}

.reminder-status {
  display: flex;
  align-items: baseline;
  gap: 10px;
  margin-top: 12px;
  max-width: 58ch;
  font-size: var(--text-sm);
  color: var(--color-muted);
}

.reminder-dot {
  flex: 0 0 auto;
  width: 6px;
  height: 6px;
  transform: translateY(-2px);
  background: var(--color-dim);
  transition: background-color var(--duration-fast) var(--ease-out);
}

.reminder-panel[data-state='loading'] .reminder-dot {
  background: var(--color-accent);
}

.reminder-panel[data-state='success'] .reminder-dot {
  background: var(--color-success);
}

.reminder-panel[data-state='cooldown'] .reminder-dot,
.reminder-panel[data-state='paused'] .reminder-dot {
  background: var(--color-warn);
}

.reminder-panel[data-state='error'] .reminder-dot {
  background: var(--color-error);
}

.reminder-progress {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 1px;
  background: var(--color-accent-dim);
  transform-origin: left center;
  transition: transform 1s linear;
}

.reminder-panel[data-state='success'] .reminder-progress {
  background: var(--color-success);
}

.reminder-panel[data-state='cooldown'] .reminder-progress {
  background: var(--color-warn);
}

.reminder-privacy {
  display: inline-flex;
  align-items: center;
  min-height: 28px;
  margin-top: 12px;
  font-size: var(--text-sm);
}

@keyframes reminder-sweep {
  0% {
    transform: translateX(-100%) scaleX(0.45);
  }
  50% {
    transform: translateX(35%) scaleX(0.6);
  }
  100% {
    transform: translateX(100%) scaleX(0.45);
  }
}

@media (max-width: 560px) {
  .reminder-panel {
    padding: 14px;
  }
  .reminder-button {
    width: 100%;
  }
}

@media (prefers-reduced-motion: reduce) {
  .reminder-panel,
  .reminder-button,
  .reminder-glyph,
  .reminder-dot,
  .reminder-progress {
    transition: none;
  }
  .reminder-panel[data-state='loading']::after {
    animation: none;
    transform: none;
  }
}
</style>
