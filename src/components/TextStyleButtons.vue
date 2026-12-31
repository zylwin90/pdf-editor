<script setup lang="ts">
import { Bold, Italic } from 'lucide-vue-next';
defineProps<{ bold: boolean; italic: boolean; disabled?: boolean }>();
const emit = defineEmits<{ 'update:bold': [value: boolean]; 'update:italic': [value: boolean] }>();
</script>
<template>
  <div class="text-style-buttons" role="group" aria-label="文字样式">
    <button
      class="bare-icon"
      :class="{ active: bold }"
      :aria-pressed="bold"
      aria-label="加粗"
      title="加粗"
      :disabled="disabled"
      @click="emit('update:bold', !bold)"
    >
      <Bold :size="18" />
    </button>
    <button
      class="bare-icon"
      :class="{ active: italic }"
      :aria-pressed="italic"
      aria-label="斜体"
      title="斜体"
      :disabled="disabled"
      @click="emit('update:italic', !italic)"
    >
      <Italic :size="18" />
    </button>
  </div>
</template>
