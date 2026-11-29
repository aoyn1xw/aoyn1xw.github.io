<script setup lang="ts">
// Command palette, opened with ⌘K / Ctrl+K or the header control. Mirrors an
// OpenTUI select: filter the list, move with arrows, commit with Enter.
import { computed, nextTick, ref, watch } from 'vue';
import type { ShellCommand } from './commands';
import type { useShell } from './useShell';

const props = defineProps<{ shell: ReturnType<typeof useShell> }>();

const panel = ref<HTMLElement>();
const input = ref<HTMLInputElement>();
const list = ref<HTMLElement>();

const activeOptionId = computed(() => {
  const active = props.shell.results.value[props.shell.paletteIndex.value];
  return active ? `palette-option-${active.name}` : undefined;
});

watch(
  () => props.shell.paletteOpen.value,
  async open => {
    if (!open) return;
    props.shell.paletteIndex.value = 0;
    await nextTick();
    input.value?.focus();
  }
);

watch(
  () => props.shell.paletteIndex.value,
  async index => {
    if (!props.shell.paletteOpen.value) return;
    await nextTick();
    const active = list.value?.querySelectorAll<HTMLElement>('[role="option"]')[index];
    active?.scrollIntoView({ block: 'nearest' });
  }
);

function onKeydown(event: KeyboardEvent) {
  switch (event.key) {
    case 'ArrowDown':
      event.preventDefault();
      props.shell.moveSelection(1);
      break;
    case 'ArrowUp':
      event.preventDefault();
      props.shell.moveSelection(-1);
      break;
    case 'Enter':
      event.preventDefault();
      props.shell.submit();
      break;
  }
}

function onPanelKeydown(event: KeyboardEvent) {
  if (event.key !== 'Tab') return;
  const focusables = panel.value?.querySelectorAll<HTMLElement>(
    'input:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex="-1"])'
  );
  if (!focusables || focusables.length === 0) return;
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

function onInvoke(command: ShellCommand) {
  props.shell.invoke(command);
  if (command.action.kind === 'status') {
    void nextTick(() => input.value?.focus());
  }
}
</script>

<template>
  <div v-if="shell.paletteOpen.value" class="palette" @click.self="shell.closePalette()">
    <div
      ref="panel"
      class="palette__panel"
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
      @keydown="onPanelKeydown"
    >
      <div class="palette__search">
        <label class="sr-only" for="palette-filter">Search commands</label>
        <input
          id="palette-filter"
          ref="input"
          v-model="shell.paletteQuery.value"
          class="palette__input"
          type="text"
          autocomplete="off"
          spellcheck="false"
          placeholder="Find a command…"
          aria-controls="palette-listbox"
          :aria-activedescendant="activeOptionId"
          @keydown="onKeydown"
        />
      </div>
      <p v-if="shell.statusMessage.value" class="palette__status" role="status" aria-live="polite">
        {{ shell.statusMessage.value }}
      </p>
      <ul
        v-if="shell.results.value.length"
        id="palette-listbox"
        ref="list"
        class="palette__list"
        role="listbox"
        aria-label="Commands"
      >
        <li v-for="(command, index) in shell.results.value" :key="command.name" role="none">
          <button
            :id="`palette-option-${command.name}`"
            type="button"
            role="option"
            class="palette__row"
            :class="{ 'is-active': index === shell.paletteIndex.value }"
            :aria-selected="index === shell.paletteIndex.value"
            @mouseenter="shell.paletteIndex.value = index"
            @click="onInvoke(command)"
          >
            <span class="palette__name">{{ command.name }}</span>
            <span class="palette__summary">{{ command.summary }}</span>
          </button>
        </li>
      </ul>
      <p v-else class="palette__empty" role="status">No matching commands.</p>
      <p class="palette__footer">
        <kbd>↑</kbd><kbd>↓</kbd> move · <kbd>↵</kbd> go · <kbd>esc</kbd> close
      </p>
    </div>
  </div>
</template>
