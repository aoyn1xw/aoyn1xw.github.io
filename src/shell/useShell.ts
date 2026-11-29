// =============================================================================
// SHELL RUNTIME (useShell)
// =============================================================================
// The command palette only. There is no prompt input and no status bar — the
// palette is a secondary keyboard shortcut onto content the page navigation
// already exposes, so it stays out of the way until asked for.
//
// Every browser API is reached from onMounted or behind a guard so the
// composable stays safe to call during server rendering.
// =============================================================================

import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { SHELL_COMMANDS, filterCommands, resolveCommand, type ShellCommand } from './commands';

export function useShell() {
  const paletteOpen = ref(false);
  const paletteQuery = ref('');
  const paletteIndex = ref(0);
  const statusMessage = ref('');
  let previousFocus: HTMLElement | null = null;

  const results = computed(() => filterCommands(paletteQuery.value));

  /**
   * The palette shortcut is ⌘K on Apple hardware and Ctrl K elsewhere. Shown
   * as a literal ⌘ on Windows would be wrong, so the label follows the
   * platform. Resolved on mount; the trigger itself only renders post-mount.
   */
  const isApple = ref(false);
  const shortcutKey = computed(() => (isApple.value ? '⌘K' : 'Ctrl K'));

  /**
   * Present only after mount so the prerendered page ships without a dead
   * control for no-JS visitors. Adding it post-hydration cannot desynchronise
   * the client render from the server HTML.
   */
  const shellReady = ref(false);

  function closePalette(restoreFocus = true) {
    const target = previousFocus;
    previousFocus = null;
    paletteOpen.value = false;
    paletteQuery.value = '';
    paletteIndex.value = 0;
    statusMessage.value = '';
    if (restoreFocus && target && target.isConnected) {
      target.focus();
    }
  }

  function openTarget(id: string) {
    const element = document.getElementById(id);
    if (!element) return false;
    element.scrollIntoView({
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      block: 'start'
    });
    // Move focus so keyboard and screen-reader users follow the jump.
    element.setAttribute('tabindex', '-1');
    element.focus({ preventScroll: true });
    return true;
  }

  function run(command: ShellCommand) {
    const { action } = command;
    if (action.kind === 'scroll') openTarget(action.target);
    else if (action.kind === 'navigate') window.location.href = action.href;
    else if (action.kind === 'external') window.open(action.href, '_blank', 'noopener,noreferrer');
  }

  /** Run the currently highlighted command, or fall back to an exact typed match. */
  function submit() {
    const selected = results.value[paletteIndex.value];
    if (selected) {
      invoke(selected);
      return;
    }
    const exact = resolveCommand(paletteQuery.value.trim());
    if (exact) invoke(exact);
  }

  function invoke(command: ShellCommand) {
    if (command.action.kind === 'status') {
      paletteQuery.value = '';
      paletteIndex.value = 0;
      statusMessage.value = command.action.message;
      return;
    }
    const restoreFocus = command.action.kind !== 'scroll';
    closePalette(restoreFocus);
    run(command);
  }

  function openPalette() {
    if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
      previousFocus = document.activeElement;
    }
    paletteOpen.value = true;
    paletteQuery.value = '';
    paletteIndex.value = 0;
    statusMessage.value = '';
  }

  function moveSelection(delta: number) {
    const total = results.value.length;
    if (!total) return;
    paletteIndex.value = (paletteIndex.value + delta + total) % total;
  }

  function onGlobalKeydown(event: KeyboardEvent) {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      paletteOpen.value ? closePalette() : openPalette();
      return;
    }
    if (event.key === 'Escape' && paletteOpen.value) {
      event.preventDefault();
      closePalette();
    }
  }

  /** Keep the highlighted row valid whenever the filter narrows the list. */
  watch(paletteQuery, query => {
    paletteIndex.value = 0;
    if (query.trim()) statusMessage.value = '';
  });

  onMounted(() => {
    shellReady.value = true;
    // `platform` is deprecated but still the only reliable signal here;
    // userAgent keeps the check working where platform is empty.
    const platform = `${navigator.platform ?? ''} ${navigator.userAgent ?? ''}`;
    isApple.value = /Mac|iPhone|iPad|iPod/.test(platform);
    window.addEventListener('keydown', onGlobalKeydown);
  });

  onBeforeUnmount(() => {
    window.removeEventListener('keydown', onGlobalKeydown);
  });

  return {
    paletteOpen,
    paletteQuery,
    paletteIndex,
    statusMessage,
    results,
    shellReady,
    isApple,
    shortcutKey,
    commands: SHELL_COMMANDS,
    submit,
    invoke,
    openPalette,
    closePalette,
    moveSelection
  };
}