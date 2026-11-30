<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';

const endpoint = ref('');
const ready = ref(false);
const state = ref<'idle' | 'loading' | 'success' | 'cooldown' | 'error'>('idle');
const message = ref('Reminders are not configured yet.');
const until = ref(0);
const now = ref(Date.now());
let timer: ReturnType<typeof setInterval>;
let controller: AbortController | undefined;
const minutes = computed(() => Math.max(1, Math.ceil((until.value - now.value) / 60_000)));
const disabled = computed(() => !ready.value || !endpoint.value || state.value === 'loading' || until.value > now.value);

onMounted(async () => {
  timer = setInterval(() => {
    now.value = Date.now();
    if (until.value && now.value >= until.value) {
      until.value = 0;
      state.value = 'idle';
      message.value = 'Ready for another gentle nudge.';
    }
  }, 1000);
  try {
    const response = await fetch('/cs50-reminder.json', { signal: AbortSignal.timeout(5000) });
    if (!response.ok) return;
    const config = await response.json();
    if (!config.endpoint) return;
    const url = new URL(config.endpoint);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) return;
    endpoint.value = url.href;
    message.value = 'One nudge per visitor every 24 hours; five total every 24 hours.';
  } catch { /* The portfolio works without the optional service. */ }
  finally { ready.value = true; }
});
onBeforeUnmount(() => { clearInterval(timer); controller?.abort(); });

async function remind() {
  if (disabled.value) return;
  state.value = 'loading';
  message.value = 'Sending a gentle nudge…';
  controller = new AbortController();
  const timeout = setTimeout(() => controller?.abort(), 12_000);
  try {
    const response = await fetch(endpoint.value, {
      method: 'POST', headers: { 'X-CS50-Reminder': '1' },
      credentials: 'omit', referrerPolicy: 'no-referrer', signal: controller.signal
    });
    const data = await response.json();
    now.value = Date.now();
    const retry = Number(response.headers.get('Retry-After'));
    if (response.ok && data.code === 'sent') {
      state.value = 'success';
      message.value = 'Nudge sent! My CS50x problem sets have been notified.';
      until.value = now.value + 86_400_000;
    } else if (response.status === 429) {
      state.value = 'cooldown';
      message.value = data.code === 'daily_limit' ? 'The daily nudge budget is used up.' : 'You’ve already nudged me. Give me time to study!';
      until.value = now.value + (Number.isFinite(retry) && retry > 0 ? retry : 86400) * 1000;
    } else {
      state.value = 'error';
      message.value = 'Could not confirm delivery. Please try again later.';
      if (Number.isFinite(retry) && retry > 0) until.value = now.value + retry * 1000;
    }
  } catch {
    state.value = 'error';
    message.value = 'Could not reach the reminder service. Please try again later.';
  } finally { clearTimeout(timeout); }
}
</script>

<template>
  <section id="cs50" class="section reminder" aria-labelledby="cs50-title">
    <h2 id="cs50-title" class="section-title">Bully me into finishing CS50x</h2>
    <p class="contact-note">I’m working through Harvard’s CS50x. Send an anonymous, playful reminder to my Telegram. No message or account needed.</p>
    <button type="button" class="reminder-button" :disabled="disabled" :aria-busy="state === 'loading'" aria-describedby="cs50-status" @click="remind">
      Remind me to finish CS50x.
    </button>
    <p id="cs50-status" class="contact-note" role="status" aria-live="polite" aria-atomic="true">
      {{ message }}<span v-if="until > now"> Try again in {{ minutes }} minutes.</span>
    </p>
    <noscript><p class="contact-note">Enable JavaScript to send a reminder.</p></noscript>
    <a class="reminder-privacy" href="/privacy/">How reminders handle data ↗</a>
  </section>
</template>

<style scoped>
.reminder .contact-note { margin-top: 12px; }
.reminder-button {
  margin-top: 16px;
  padding: 10px 14px;
  min-height: 44px;
  max-width: 100%;
  text-align: left;
  border: var(--rule) solid var(--color-border-strong);
  color: var(--color-accent);
  font-size: var(--text-sm);
}
.reminder-button:hover:enabled { background: var(--color-surface-hover); border-color: var(--color-accent); }
.reminder-button:disabled { color: var(--color-dim); cursor: default; }
.reminder-privacy { display: inline-block; margin-top: 10px; font-size: var(--text-sm); }
</style>
