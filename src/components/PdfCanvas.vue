<script setup lang="ts">
import { computed, nextTick, onUnmounted, shallowRef, useTemplateRef, watch } from 'vue';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { Bold, Check, Italic, X } from 'lucide-vue-next';
import type { InlineEditDraft, TextRegion } from '../composables/pdfContent';
import {
  ensureFont,
  familyDefinition,
  fontAppearance,
  fontFamilies,
  fontFamily,
  fontGroups,
  readableFontName,
} from '../composables/fonts';

const props = defineProps<{
  pdf: PDFDocumentProxy;
  page: number;
  zoom: number;
  mode: 'edit' | 'add';
  regions: TextRegion[];
  selected: string;
  draft?: InlineEditDraft;
  dirty?: boolean;
  busy: boolean;
}>();
const emit = defineEmits<{
  select: [region: TextRegion];
  place: [position: { x: number; y: number }];
  error: [message: string];
  size: [width: number, height: number];
  updateDraft: [patch: Partial<InlineEditDraft>];
  commit: [];
  cancel: [];
}>();
const canvas = useTemplateRef<HTMLCanvasElement>('canvas');
const sheet = useTemplateRef<HTMLDivElement>('sheet');
const inlineInput = useTemplateRef<HTMLTextAreaElement>('inlineInput');
const width = shallowRef(595);
const height = shallowRef(842);
const rendering = shallowRef(false);
let generation = 0;
let disposed = false;
let renderedPage: PDFPageProxy | undefined;
let renderTask: ReturnType<Awaited<ReturnType<PDFDocumentProxy['getPage']>>['render']> | undefined;

const selectedRegion = computed(() =>
  props.mode === 'edit' && props.selected
    ? props.regions.find((region) => region.id === props.selected)
    : undefined,
);

const draftText = computed({
  get: () => props.draft?.text ?? '',
  set: (text: string) => emit('updateDraft', { text }),
});

const inlineFontId = computed(() => {
  if (!selectedRegion.value || !props.draft) return undefined;
  return props.draft.fontId === 'auto' ? selectedRegion.value.fallbackFontId : props.draft.fontId;
});

const inlineAppearance = computed(() => {
  if (!props.draft) return { weight: 400, bold: false, italic: false };
  return fontAppearance(inlineFontId.value, {
    weight: props.draft.weight,
    bold: props.draft.bold,
    italic: props.draft.italic,
  });
});

const inlineCssFontFamily = computed(() => {
  if (!props.draft) return 'sans-serif';
  const fallback = fontFamily(inlineFontId.value, {
    weight: props.draft.weight,
    bold: props.draft.bold,
    italic: props.draft.italic,
  });
  if (
    props.draft.fontId === 'auto' &&
    selectedRegion.value &&
    readableFontName(selectedRegion.value.font)
  ) {
    const rawName = selectedRegion.value.font
      .replace(/^[A-Z]{6}\+/, '')
      .replace(/[-,](Regular|Bold|Italic|BoldItalic|PSMT|MT)$/i, '')
      .replace(/"/g, '');
    if (rawName) return `"${rawName}", ${fallback}`;
  }
  return fallback;
});

const inlineLineHeightPx = computed(() => {
  if (!props.draft || !selectedRegion.value) return '1.2';
  if (props.draft.text.includes('\n')) {
    return props.draft.size * 1.4 * props.zoom + 'px';
  }
  const boxHeight = Math.max(
    props.draft.size,
    selectedRegion.value.bounds[3] - selectedRegion.value.bounds[1],
  );
  return boxHeight * props.zoom + 'px';
});

watch(
  [inlineFontId, () => props.draft?.weight, () => props.draft?.bold, () => props.draft?.italic],
  () => {
    if (!inlineFontId.value || !props.draft) return;
    void ensureFont(inlineFontId.value, {
      weight: props.draft.weight,
      bold: props.draft.bold,
      italic: props.draft.italic,
    }).catch(() => {});
  },
  { immediate: true },
);

watch(
  () => props.selected,
  async (value) => {
    if (!value || props.mode !== 'edit') return;
    await nextTick();
    const el = inlineInput.value;
    if (el && document.activeElement !== el) {
      el.focus({ preventScroll: true });
      el.setSelectionRange(el.value.length, el.value.length);
    }
  },
);

function handleSheetPointerDown(event: PointerEvent) {
  if (props.mode !== 'edit' || !selectedRegion.value || props.busy) return;
  const target = event.target as HTMLElement | null;
  if (!target) return;
  if (target.closest('.inline-editor-wrap') || target.closest('.original-text-target')) return;
  if (!props.dirty) emit('cancel');
}

function handleInlineKeydown(event: KeyboardEvent) {
  if (event.isComposing) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    emit('cancel');
  }
}

async function handleToolbarFont(event: Event) {
  const value = (event.target as HTMLSelectElement).value;
  if (value !== 'auto' && props.draft) {
    try {
      await ensureFont(value, {
        weight: props.draft.weight,
        bold: props.draft.bold,
        italic: props.draft.italic,
      });
    } catch {
      emit('error', '字体加载失败，请检查网络后重试。');
      return;
    }
  }
  emit('updateDraft', { fontId: value });
}

watch(
  () => [props.pdf, props.page],
  async () => {
    const current = ++generation;
    renderTask?.cancel();
    rendering.value = true;
    try {
      const page = await props.pdf.getPage(props.page);
      if (current !== generation || disposed) return;
      renderedPage = page;
      const viewport = page.getViewport({ scale: 1 });
      width.value = viewport.width;
      height.value = viewport.height;
      emit('size', viewport.width, viewport.height);
      const temporary = document.createElement('canvas');
      const highResolution = page.getViewport({ scale: 2 });
      temporary.width = Math.ceil(highResolution.width);
      temporary.height = Math.ceil(highResolution.height);
      renderTask = page.render({ canvas: temporary, viewport: highResolution });
      await renderTask.promise;
      if (current !== generation || disposed || !canvas.value) return;
      canvas.value.width = temporary.width;
      canvas.value.height = temporary.height;
      canvas.value.getContext('2d')!.drawImage(temporary, 0, 0);
    } catch (cause) {
      if (current === generation && !disposed)
        emit('error', cause instanceof Error ? cause.message : '页面渲染失败。');
    } finally {
      if (current === generation) rendering.value = false;
    }
  },
  { immediate: true, flush: 'post' },
);
onUnmounted(() => {
  disposed = true;
  generation++;
  renderTask?.cancel();
  const page = renderedPage;
  if (renderTask)
    void renderTask.promise
      .catch(() => {})
      .then(() => page?.cleanup())
      .catch(() => {});
  else page?.cleanup();
});
</script>

<template>
  <div
    ref="sheet"
    class="pdf-sheet"
    :class="{ 'add-mode': mode === 'add' }"
    :style="{ width: width * zoom + 'px', height: height * zoom + 'px' }"
    @pointerdown="handleSheetPointerDown"
  >
    <canvas ref="canvas" class="pdf-image" />
    <template v-if="mode === 'edit' && !busy && !rendering">
      <button
        v-for="region in regions"
        :key="region.id"
        v-memo="[region, zoom, selected === region.id]"
        class="original-text-target"
        :class="{ selected: selected === region.id, unsupported: !region.editable }"
        :disabled="!region.editable"
        :aria-label="`编辑文字：${region.text}`"
        :title="region.editable ? '点击编辑文字' : '此处为旋转或竖排文字，暂不支持编辑'"
        :style="{
          left: region.bounds[0] * zoom + 'px',
          top: region.bounds[1] * zoom + 'px',
          width: Math.max(8, region.bounds[2] - region.bounds[0]) * zoom + 'px',
          height: Math.max(8, region.bounds[3] - region.bounds[1]) * zoom + 'px',
        }"
        @click="emit('select', region)"
      />
    </template>
    <div
      v-if="selectedRegion && draft && !rendering"
      class="inline-editor-wrap"
      :style="{
        left: selectedRegion.bounds[0] * zoom + 'px',
        top: selectedRegion.bounds[1] * zoom + 'px',
        minWidth: Math.max(24, selectedRegion.bounds[2] - selectedRegion.bounds[0]) * zoom + 'px',
        minHeight: Math.max(14, selectedRegion.bounds[3] - selectedRegion.bounds[1]) * zoom + 'px',
      }"
      @pointerdown.stop
      @click.stop
    >
      <div
        class="inline-toolbar"
        :class="{ below: selectedRegion.bounds[1] * zoom < 56 }"
        :style="{
          '--sheet-width': width * zoom + 'px',
          '--space-right': (width - selectedRegion.bounds[0]) * zoom + 'px',
        }"
        role="toolbar"
        aria-label="原位文字样式"
      >
        <select
          class="inline-toolbar-font"
          :value="draft.fontId === 'auto' ? 'auto' : familyDefinition(draft.fontId).id"
          :disabled="busy"
          aria-label="字体家族"
          @change="handleToolbarFont"
        >
          <option value="auto">原字体</option>
          <optgroup v-for="group in fontGroups" :key="group" :label="group">
            <option
              v-for="font in fontFamilies.filter((item) => item.group === group)"
              :key="font.id"
              :value="font.id"
            >
              {{ font.label }}
            </option>
          </optgroup>
        </select>
        <input
          class="inline-toolbar-size"
          type="number"
          min="6"
          max="144"
          :value="Math.round(draft.size * 10) / 10"
          :disabled="busy"
          aria-label="字号"
          title="字号"
          @input="
            emit('updateDraft', {
              size: Number(($event.target as HTMLInputElement).value) || 16,
            })
          "
          @change="
            emit('updateDraft', {
              size: Math.max(
                6,
                Math.min(144, Number(($event.target as HTMLInputElement).value) || 16),
              ),
            })
          "
        />
        <button
          class="inline-toolbar-btn"
          :class="{ active: inlineAppearance.bold }"
          :disabled="busy"
          title="加粗"
          aria-label="加粗"
          @click="
            emit('updateDraft', {
              bold: !inlineAppearance.bold,
              weight: !inlineAppearance.bold ? 700 : 400,
            })
          "
        >
          <Bold :size="14" />
        </button>
        <button
          class="inline-toolbar-btn"
          :class="{ active: inlineAppearance.italic }"
          :disabled="busy"
          title="斜体"
          aria-label="斜体"
          @click="emit('updateDraft', { italic: !inlineAppearance.italic })"
        >
          <Italic :size="14" />
        </button>
        <input
          class="inline-toolbar-color"
          type="color"
          :value="draft.color"
          :disabled="busy"
          title="文字颜色"
          aria-label="文字颜色"
          @input="
            emit('updateDraft', {
              color: ($event.target as HTMLInputElement).value,
            })
          "
        />
        <span class="inline-toolbar-sep" />
        <button
          class="inline-toolbar-btn apply"
          :disabled="busy"
          title="保存修改"
          aria-label="应用修改"
          @click="emit('commit')"
        >
          <Check :size="15" />
        </button>
        <button
          class="inline-toolbar-btn"
          :disabled="busy"
          title="取消 (Esc)"
          aria-label="取消修改"
          @click="emit('cancel')"
        >
          <X :size="15" />
        </button>
      </div>
      <div
        class="inline-editor-box"
        :style="{
          fontFamily: inlineCssFontFamily,
          fontWeight: inlineAppearance.bold ? 700 : 400,
          fontStyle: inlineAppearance.italic ? 'italic' : 'normal',
          fontSize: draft.size * zoom + 'px',
          lineHeight: inlineLineHeightPx,
          color: draft.color,
        }"
      >
        <span class="inline-editor-mirror" aria-hidden="true">
          {{ (draft.text || ' ') + (draft.text.endsWith('\n') ? ' ' : '') }}
        </span>
        <textarea
          ref="inlineInput"
          class="inline-editor-input"
          v-model="draftText"
          :disabled="busy"
          aria-label="原位编辑文字"
          @keydown="handleInlineKeydown"
        />
      </div>
    </div>
    <slot :page-width="width" :page-height="height" :rendering="rendering" />
    <div v-if="rendering" class="page-loading">正在渲染页面…</div>
  </div>
</template>
