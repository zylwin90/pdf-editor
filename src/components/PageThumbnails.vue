<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, shallowRef, useTemplateRef, watch } from 'vue';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { X } from 'lucide-vue-next';
const props = defineProps<{ pdf: PDFDocumentProxy; current: number }>();
const emit = defineEmits<{ navigate: [page: number]; close: [] }>();
const root = useTemplateRef<HTMLDivElement>('root');
const images = shallowRef<Record<number, string>>({});
const failed = shallowRef<Set<number>>(new Set());
const elements = new Map<number, HTMLElement>();
const queued = new Set<number>();
let observer: IntersectionObserver | undefined;
let resizeObserver: ResizeObserver | undefined;
let renderWidth = 248;
let running = false;
let generation = 0;
let disposed = false;
let task: ReturnType<Awaited<ReturnType<PDFDocumentProxy['getPage']>>['render']> | undefined;
function elementRef(number: number, element: unknown) {
  if (element instanceof HTMLElement) {
    elements.set(number, element);
    observer?.observe(element);
  } else elements.delete(number);
}

async function processQueue() {
  if (running || disposed) return;
  running = true;
  try {
    while (queued.size && !disposed) {
      const number = queued.values().next().value!;
      queued.delete(number);
      const token = generation;
      const source = props.pdf;
      try {
        const page = await source.getPage(number);
        if (token !== generation || disposed) continue;
        const original = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: renderWidth / original.width });
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        task = page.render({ canvas, viewport });
        await task.promise;
        if (token === generation && !disposed)
          images.value = { ...images.value, [number]: canvas.toDataURL('image/png') };
        page.cleanup();
      } catch {
        if (token === generation && !disposed) failed.value = new Set([...failed.value, number]);
      }
    }
  } finally {
    running = false;
  }
}

function observe() {
  observer?.disconnect();
  observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const number = Number((entry.target as HTMLElement).dataset.thumbnail);
        if (entry.isIntersecting && !images.value[number] && !failed.value.has(number))
          queued.add(number);
        if (!entry.isIntersecting) queued.delete(number);
      }
      void processQueue();
    },
    { root: root.value, rootMargin: '100px' },
  );
  for (const element of elements.values()) observer.observe(element);
}

function followCurrent() {
  const container = root.value;
  const element = elements.get(props.current);
  if (!container || !element) return;
  const rect = element.getBoundingClientRect();
  const bounds = container.getBoundingClientRect();
  if (rect.top < bounds.top || rect.bottom > bounds.bottom) {
    container.scrollTop += rect.top - bounds.top - (container.clientHeight - rect.height) / 2;
  }
}
watch(
  () => props.current,
  async () => {
    await nextTick();
    followCurrent();
  },
);
watch(
  () => props.pdf,
  async () => {
    generation++;
    task?.cancel();
    queued.clear();
    images.value = {};
    failed.value = new Set();
    await nextTick();
    if (!disposed) {
      observe();
      followCurrent();
    }
  },
);
onMounted(() => {
  observe();
  resizeObserver = new ResizeObserver(() => {
    const width = root.value?.clientWidth ?? 0;
    if (!width) return;
    const nextWidth = Math.min(
      1000,
      Math.max(248, Math.ceil(width * Math.min(window.devicePixelRatio || 1, 3))),
    );
    if (Math.abs(nextWidth - renderWidth) > 16) {
      renderWidth = nextWidth;
      generation++;
      task?.cancel();
      queued.clear();
      images.value = {};
      failed.value = new Set();
      observe();
    }
    followCurrent();
  });
  if (root.value) resizeObserver.observe(root.value);
});
onUnmounted(() => {
  disposed = true;
  generation++;
  queued.clear();
  observer?.disconnect();
  resizeObserver?.disconnect();
  task?.cancel();
});
</script>
<template>
  <aside class="thumbnail-sidebar">
    <div class="thumbnail-heading">
      <strong>
        页面
        <span>共 {{ pdf.numPages }} 页</span>
      </strong>
      <button
        class="mobile-thumbnail-close bare-icon"
        aria-label="关闭页面面板"
        title="关闭"
        @click="emit('close')"
      >
        <X :size="22" />
      </button>
    </div>
    <div ref="root" class="thumbnail-scroll">
      <button
        v-for="number in pdf.numPages"
        :key="number"
        :ref="(element) => elementRef(number, element)"
        class="thumbnail-button"
        :class="{ active: current === number }"
        :data-thumbnail="number"
        :aria-label="`跳转到第 ${number} 页`"
        :aria-current="current === number ? 'page' : undefined"
        @click="emit('navigate', number)"
      >
        <div class="thumbnail-preview">
          <img v-if="images[number]" :src="images[number]" :alt="`第 ${number} 页`" />
          <span v-else>{{ failed.has(number) ? '预览不可用' : number }}</span>
        </div>
        <span class="thumbnail-page-number">{{ number }}</span>
      </button>
    </div>
  </aside>
</template>
