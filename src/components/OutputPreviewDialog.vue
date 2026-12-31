<script setup lang="ts">
import { computed, nextTick, onUnmounted, shallowRef, useTemplateRef, watch } from 'vue';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import { X } from 'lucide-vue-next';

const props = defineProps<{
  url: string;
  pdf?: PDFDocumentProxy;
  canvasMode: boolean;
}>();
const emit = defineEmits<{
  close: [];
}>();

const container = useTemplateRef<HTMLDivElement>('container');
const pageCount = computed(() => props.pdf?.numPages ?? 0);
const pages = computed(() => Array.from({ length: pageCount.value }, (_, index) => index + 1));
const canvasMap = new Map<number, HTMLCanvasElement>();
const renderError = shallowRef('');
const rendering = shallowRef(false);
const activeTasks: RenderTask[] = [];
let generation = 0;

function setCanvas(pageNumber: number, el: unknown) {
  if (el instanceof HTMLCanvasElement) canvasMap.set(pageNumber, el);
  else canvasMap.delete(pageNumber);
}

function cancelTasks() {
  for (const task of activeTasks) task.cancel();
  activeTasks.length = 0;
}

async function renderAll() {
  const doc = props.pdf;
  const host = container.value;
  if (!props.canvasMode || !doc || !host) return;
  const current = ++generation;
  cancelTasks();
  renderError.value = '';
  rendering.value = true;
  await nextTick();
  if (current !== generation) return;
  const availableWidth = Math.max(240, host.clientWidth - 24);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  try {
    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber++) {
      if (current !== generation) return;
      const canvas = canvasMap.get(pageNumber);
      if (!canvas) continue;
      const page = await doc.getPage(pageNumber);
      if (current !== generation) return;
      const baseViewport = page.getViewport({ scale: 1 });
      const cssScale = Math.min(2, availableWidth / baseViewport.width);
      const cssWidth = Math.floor(baseViewport.width * cssScale);
      const cssHeight = Math.floor(baseViewport.height * cssScale);
      const viewport = page.getViewport({ scale: cssScale * dpr });
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      canvas.style.width = `${cssWidth}px`;
      canvas.style.height = `${cssHeight}px`;
      const task = page.render({ canvas, viewport });
      activeTasks.push(task);
      await task.promise;
      page.cleanup();
    }
  } catch (cause) {
    if (
      current === generation &&
      !(cause instanceof Error && cause.name === 'RenderingCancelledException')
    ) {
      renderError.value =
        cause instanceof Error ? cause.message : '预览渲染失败，请直接导出 PDF 查看。';
    }
  } finally {
    if (current === generation) rendering.value = false;
  }
}

watch(
  [() => props.pdf, () => props.canvasMode, container],
  () => {
    if (props.canvasMode && props.pdf && container.value) void renderAll();
  },
  { immediate: true, flush: 'post' },
);

onUnmounted(() => {
  generation++;
  cancelTasks();
  canvasMap.clear();
});
</script>

<template>
  <div class="output-preview-backdrop" @click.self="emit('close')" @keydown.esc="emit('close')">
    <section
      class="output-preview-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="output-preview-title"
    >
      <header>
        <div class="output-preview-heading">
          <strong id="output-preview-title">PDF 导出效果预览</strong>
          <span v-if="canvasMode && pageCount > 0" class="output-preview-count">
            共 {{ pageCount }} 页
          </span>
        </div>
        <button class="bare-icon" aria-label="关闭预览" title="关闭预览" @click="emit('close')">
          <X :size="16" />
        </button>
      </header>
      <div v-if="canvasMode && pdf" ref="container" class="output-preview-pages">
        <p v-if="renderError" class="output-preview-error">{{ renderError }}</p>
        <figure v-for="number in pages" :key="number" class="output-preview-page">
          <canvas :ref="(el) => setCanvas(number, el)" />
          <figcaption>{{ number }} / {{ pageCount }}</figcaption>
        </figure>
        <p v-if="rendering" class="output-preview-loading">正在渲染预览…</p>
      </div>
      <iframe v-else :src="url" title="PDF 导出效果预览" />
    </section>
  </div>
</template>
