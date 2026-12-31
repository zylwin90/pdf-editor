<script setup lang="ts">
import { shallowRef, watch } from 'vue';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { InlineEditDraft, TextRegion } from '../composables/pdfContent';
import type { Placement, PlacementKind } from '../composables/placements';
import PdfCanvas from './PdfCanvas.vue';
import PlacementLayer from './PlacementLayer.vue';
const props = defineProps<{
  source: PDFDocumentProxy;
  page: number;
  zoom: number;
  mode: 'edit' | 'add';
  selected: string;
  selectedPage: number;
  draft?: InlineEditDraft;
  dirty?: boolean;
  fields: Placement[];
  selectedField: string;
  draggingId?: string;
  busy: boolean;
  placementKind?: PlacementKind;
  inspect: (page: number) => Promise<TextRegion[]>;
}>();
const emit = defineEmits<{
  select: [region: TextRegion, page: number];
  size: [width: number, height: number];
  error: [message: string];
  fieldSelect: [id: string];
  update: [field: Placement];
  remove: [id: string];
  duplicate: [id: string];
  moveStart: [field: Placement, event: PointerEvent];
  configure: [field: Placement];
  create: [kind: PlacementKind, x: number, y: number, page: number];
  updateDraft: [patch: Partial<InlineEditDraft>];
  commit: [];
  cancel: [];
}>();
const regions = shallowRef<TextRegion[]>([]);
const inspecting = shallowRef(false);
watch(
  () => [props.source, props.page, props.mode],
  async (_values, _old, onCleanup) => {
    let cancelled = false;
    onCleanup(() => {
      cancelled = true;
    });
    regions.value = [];
    inspecting.value = false;
    if (props.mode !== 'edit') return;
    inspecting.value = true;
    try {
      const next = await props.inspect(props.page);
      if (!cancelled) regions.value = next;
    } catch (cause) {
      if (!cancelled) emit('error', cause instanceof Error ? cause.message : '读取文字失败。');
    } finally {
      if (!cancelled) inspecting.value = false;
    }
  },
  { immediate: true },
);
</script>
<template>
  <PdfCanvas
    :pdf="source"
    :page="page"
    :zoom="zoom"
    :mode="mode"
    :regions="regions"
    :selected="selectedPage === page ? selected : ''"
    :draft="draft"
    :dirty="dirty"
    :busy="busy"
    @select="emit('select', $event, page)"
    @size="(width, height) => emit('size', width, height)"
    @error="emit('error', $event)"
    @update-draft="emit('updateDraft', $event)"
    @commit="emit('commit')"
    @cancel="emit('cancel')"
  >
    <template #default="{ pageWidth, pageHeight, rendering }">
      <div v-if="inspecting" class="page-loading" role="status">正在识别可编辑文字…</div>
      <PlacementLayer
        :fields="fields"
        :placement-kind="placementKind"
        :page="page"
        :zoom="zoom"
        :page-width="pageWidth"
        :page-height="pageHeight"
        :selected="selectedField"
        :dragging-id="draggingId"
        :disabled="busy || rendering || mode !== 'add'"
        @select="emit('fieldSelect', $event)"
        @error="emit('error', $event)"
        @move-start="(field, event) => emit('moveStart', field, event)"
        @update="emit('update', $event)"
        @remove="emit('remove', $event)"
        @duplicate="emit('duplicate', $event)"
        @configure="emit('configure', $event)"
        @create="(kind, x, y) => emit('create', kind, x, y, page)"
      />
    </template>
  </PdfCanvas>
</template>
