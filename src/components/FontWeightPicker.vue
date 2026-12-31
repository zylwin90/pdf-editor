<script setup lang="ts">
import { computed } from 'vue';
import { builtinFonts, familyDefinition, weightLabel } from '../composables/fonts';
const props = defineProps<{
  modelValue?: number | null;
  familyId?: string;
  disabled?: boolean;
  id: string;
  allowPreserve?: boolean;
}>();
const emit = defineEmits<{ 'update:modelValue': [weight: number | null] }>();
const weights = computed(() =>
  [
    ...new Set([
      400,
      700,
      ...builtinFonts
        .filter((font) => font.familyId === familyDefinition(props.familyId).id)
        .map((font) => font.weight),
      ...(props.modelValue == null ? [] : [props.modelValue]),
    ]),
  ].sort((a, b) => a - b),
);
function change(event: Event) {
  const value = (event.target as HTMLSelectElement).value;
  emit('update:modelValue', value === 'preserve' ? null : Number(value));
}
</script>
<template>
  <select
    :id="id"
    class="font-weight-picker"
    :value="modelValue == null && allowPreserve ? 'preserve' : (modelValue ?? 400)"
    :disabled="disabled"
    @change="change"
  >
    <option v-if="allowPreserve" value="preserve">未知 · 保留原字重</option>
    <option v-for="weight in weights" :key="weight" :value="weight">
      {{ weightLabel(weight) }}
    </option>
  </select>
</template>
