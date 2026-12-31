<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, shallowRef, useTemplateRef, watch } from 'vue';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import DocumentPage from './DocumentPage.vue';
import type { InlineEditDraft, TextRegion } from '../composables/pdfContent';
import { fontAppearance, fontFamily } from '../composables/fonts';
import {
  movePlacementToPage,
  textLayout,
  placementLabels,
  type Placement,
} from '../composables/placements';
defineOptions({ inheritAttrs: false });
const props = defineProps<{
  source: PDFDocumentProxy;
  zoom: number;
  keepPage?: number;
  mode: 'edit' | 'add';
  selected: string;
  selectedPage: number;
  draft?: InlineEditDraft;
  dirty?: boolean;
  fields: Placement[];
  selectedField: string;
  busy: boolean;
  inspect: (page: number) => Promise<TextRegion[]>;
}>();
const emit = defineEmits<{
  current: [page: number];
  error: [message: string];
  update: [field: Placement];
  paletteStart: [];
  paletteDrop: [field: Placement];
  zoom: [value: number];
}>();
const scroller = useTemplateRef<HTMLDivElement>('scroller');
const pagesContainer = useTemplateRef<HTMLDivElement>('pagesContainer');
const current = shallowRef(1);
const sizes = shallowRef<Record<number, { width: number; height: number }>>({});
const defaultSize = shallowRef({ width: 595, height: 842 });
const pages = computed(() =>
  Array.from({ length: props.source.numPages }, (_, index) => index + 1),
);
const mounted = computed(() => {
  const first = Math.max(1, Math.min(current.value - 1, props.source.numPages - 2));
  const result = new Set(
    [first, first + 1, first + 2].filter((number) => number <= props.source.numPages),
  );
  if (props.keepPage) result.add(props.keepPage);
  return result;
});
const elements = new Map<number, HTMLElement>();
let frame = 0;
interface DragState {
  field: Placement;
  fromPalette: boolean;
  pointerId: number;
  startX: number;
  startY: number;
  x: number;
  y: number;
  grabX: number;
  grabY: number;
  moved: boolean;
  fontSize: number;
}
const dragState = shallowRef<DragState>();
let dragFrame = 0;
let dragGeneration = 0;
function detachDrag() {
  cancelAnimationFrame(dragFrame);
  window.removeEventListener('pointermove', moveDrag);
  window.removeEventListener('pointerup', finishDrag);
  window.removeEventListener('pointercancel', cancelDrag);
  window.removeEventListener('blur', cancelDrag);
  window.removeEventListener('keydown', dragKey);
}

function cancelDrag() {
  dragGeneration++;
  detachDrag();
  dragState.value = undefined;
}

function dragKey(event: KeyboardEvent) {
  if (event.key === 'Escape') cancelDrag();
}

function startDrag(field: Placement, event: PointerEvent, fromPalette = false) {
  if (props.busy || (!fromPalette && props.mode !== 'add')) return;
  cancelDrag();
  const rect = elements.get(field.page)?.getBoundingClientRect();
  if (!rect) return;
  dragState.value = {
    field: { ...field },
    fromPalette,
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    x: event.clientX,
    y: event.clientY,
    grabX: fromPalette ? field.width / 2 : (event.clientX - rect.left) / props.zoom - field.x,
    grabY: fromPalette ? field.height / 2 : (event.clientY - rect.top) / props.zoom - field.y,
    moved: false,
    fontSize: field.kind === 'text' ? textLayout(field).size : field.size,
  };
  window.addEventListener('pointermove', moveDrag, { passive: false });
  window.addEventListener('pointerup', finishDrag);
  window.addEventListener('pointercancel', cancelDrag);
  window.addEventListener('blur', cancelDrag);
  window.addEventListener('keydown', dragKey);
  dragFrame = requestAnimationFrame(autoScroll);
}

function moveDrag(event: PointerEvent) {
  const state = dragState.value;
  if (!state || event.pointerId !== state.pointerId) return;
  const threshold = state.fromPalette ? 7 : 3;
  if (!state.moved && Math.hypot(event.clientX - state.startX, event.clientY - state.startY) < threshold)
    return;
  if (event.cancelable) event.preventDefault();
  if (state.fromPalette && !state.moved) {
    // The palette button unmounts when the sheet closes. Keep capture on the document.
    scroller.value?.setPointerCapture(event.pointerId);
    emit('paletteStart');
  }
  dragState.value = {
    ...state,
    x: event.clientX,
    y: event.clientY,
    moved: true,
  };
}

function autoScroll() {
  const state = dragState.value;
  const container = scroller.value;
  if (!state || !container) return;
  if (state.moved) {
    const bounds = container.getBoundingClientRect();
    if (
      state.x >= bounds.left &&
      state.x <= bounds.right &&
      (!state.fromPalette || (state.y >= bounds.top && state.y <= bounds.bottom))
    ) {
      const edge = Math.min(70, bounds.height / 4);
      const speed =
        state.y < bounds.top + edge
          ? -Math.min(20, ((bounds.top + edge - state.y) / edge) * 20)
          : state.y > bounds.bottom - edge
            ? Math.min(20, ((state.y - bounds.bottom + edge) / edge) * 20)
            : 0;
      const previous = container.scrollTop;
      if (speed) container.scrollTop += speed;
      if (state.fromPalette && previous !== container.scrollTop) dragState.value = { ...state };
    }
  }
  dragFrame = requestAnimationFrame(autoScroll);
}

function palettePage(x: number, y: number) {
  const shell = document.elementFromPoint(x, y)?.closest<HTMLElement>('.page-shell');
  if (!shell || !pagesContainer.value?.contains(shell)) return;
  const rect = shell.getBoundingClientRect();
  if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom)
    return Number(shell.dataset.page);
}

function nearestPage(x: number, y: number) {
  let target: number | undefined;
  let closest = Infinity;
  for (const [number, element] of elements) {
    const rect = element.getBoundingClientRect();
    const dx = Math.max(rect.left - x, 0, x - rect.right);
    const dy = Math.max(rect.top - y, 0, y - rect.bottom);
    const distance = dx * dx + dy * dy;
    if (distance < closest) {
      closest = distance;
      target = number;
      if (!distance) break;
    }
  }
  return target;
}

function positionOnPage(state: DragState, page: number, x: number, y: number) {
  const rect = elements.get(page)!.getBoundingClientRect();
  const field = movePlacementToPage(
    state.field,
    { page, left: rect.left, top: rect.top, ...pageSize(page) },
    { x, y },
    { x: state.grabX, y: state.grabY },
    props.zoom,
  );
  return { field, left: rect.left + field.x * props.zoom, top: rect.top + field.y * props.zoom };
}

const dragPreview = computed(() => {
  const state = dragState.value;
  if (!state?.moved) return;
  const page = state.fromPalette && palettePage(state.x, state.y);
  if (page) return { ...positionOnPage(state, page, state.x, state.y), valid: true };
  return {
    field: state.field,
    left: state.x - state.grabX * props.zoom,
    top: state.y - state.grabY * props.zoom,
    valid: !state.fromPalette,
  };
});

async function finishDrag(event: PointerEvent) {
  const state = dragState.value;
  if (!state || event.pointerId !== state.pointerId) return;
  detachDrag();
  const token = dragGeneration;
  const container = scroller.value;
  if (!state.moved || !container) {
    cancelDrag();
    return;
  }
  const bounds = container.getBoundingClientRect();
  if (
    event.clientX < bounds.left ||
    event.clientX > bounds.right ||
    event.clientY < bounds.top ||
    event.clientY > bounds.bottom
  ) {
    cancelDrag();
    return;
  }
  const targetPage = state.fromPalette
    ? palettePage(event.clientX, event.clientY)
    : nearestPage(event.clientX, event.clientY);
  if (!targetPage) {
    cancelDrag();
    return;
  }
  try {
    const source = props.source;
    const page = await source.getPage(targetPage);
    if (token !== dragGeneration || source !== props.source || props.busy) return;
    const viewport = page.getViewport({ scale: 1 });
    recordSize(targetPage, viewport.width, viewport.height);
    await nextTick();
    if (token !== dragGeneration) return;
    const { field } = positionOnPage(state, targetPage, event.clientX, event.clientY);
    if (state.fromPalette) emit('paletteDrop', field);
    else emit('update', field);
    current.value = targetPage;
    emit('current', targetPage);
  } catch (cause) {
    if (token === dragGeneration)
      emit('error', cause instanceof Error ? cause.message : '移动组件失败，请重试。');
  } finally {
    if (token === dragGeneration) cancelDrag();
  }
}
watch(() => [props.source, props.zoom, props.busy, props.mode], cancelDrag);
function setElement(number: number, element: unknown) {
  if (element instanceof HTMLElement) elements.set(number, element);
  else elements.delete(number);
}

function pageSize(number: number) {
  return sizes.value[number] ?? defaultSize.value;
}

function recordSize(number: number, width: number, height: number) {
  if (sizes.value[number]?.width === width && sizes.value[number]?.height === height) return;
  sizes.value = { ...sizes.value, [number]: { width, height } };
}

function trackScroll() {
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    const container = scroller.value;
    if (!container) return;
    const target =
      container.getBoundingClientRect().top + Math.min(container.clientHeight * 0.35, 250);
    let closest = 1;
    let distance = Infinity;
    for (const [number, element] of elements) {
      const rect = element.getBoundingClientRect();
      const next =
        target < rect.top ? rect.top - target : target > rect.bottom ? target - rect.bottom : 0;
      if (next < distance) {
        distance = next;
        closest = number;
      }
    }
    if (current.value !== closest) {
      current.value = closest;
      emit('current', closest);
    }
  });
}

async function scrollToPage(number: number) {
  if (number < 1 || number > props.source.numPages) return;
  current.value = number;
  emit('current', number);
  await nextTick();
  const element = elements.get(number);
  const container = scroller.value;
  if (!element || !container) return;
  const top =
    element.getBoundingClientRect().top -
    container.getBoundingClientRect().top +
    container.scrollTop -
    22;
  container.scrollTo({ top, behavior: 'instant' });
}
watch(
  () => props.source,
  async (source, _old, onCleanup) => {
    let cancelled = false;
    onCleanup(() => {
      cancelled = true;
    });
    try {
      const first = await source.getPage(1);
      const viewport = first.getViewport({ scale: 1 });
      if (!cancelled) defaultSize.value = { width: viewport.width, height: viewport.height };
    } catch (cause) {
      if (!cancelled) emit('error', cause instanceof Error ? cause.message : '读取页面尺寸失败。');
    }
  },
  { immediate: true },
);
interface PinchState {
  startDistance: number;
  startZoom: number;
  originX: number;
  originY: number;
  startMidX: number;
  startMidY: number;
  curMidX: number;
  curMidY: number;
  scale: number;
}
const pinchState = shallowRef<PinchState>();
let pendingPinchScroll: { left: number; top: number } | undefined;
const pinchStyle = computed(() => {
  const state = pinchState.value;
  if (!state) return undefined;
  const tx = state.originX * (1 - state.scale) + (state.curMidX - state.startMidX);
  const ty = state.originY * (1 - state.scale) + (state.curMidY - state.startMidY);
  return {
    transform: `translate(${tx}px, ${ty}px) scale(${state.scale})`,
    willChange: 'transform',
  };
});

function touchMetrics(touches: TouchList) {
  const a = touches[0]!;
  const b = touches[1]!;
  return {
    distance: Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY),
    midX: (a.clientX + b.clientX) / 2,
    midY: (a.clientY + b.clientY) / 2,
  };
}

function handleTouchStart(event: TouchEvent) {
  if (event.touches.length !== 2) return;
  const pagesEl = pagesContainer.value;
  if (!pagesEl) return;
  const { distance, midX, midY } = touchMetrics(event.touches);
  if (distance < 4) return;
  event.preventDefault();
  cancelDrag();
  const rect = pagesEl.getBoundingClientRect();
  pinchState.value = {
    startDistance: distance,
    startZoom: props.zoom,
    originX: midX - rect.left,
    originY: midY - rect.top,
    startMidX: midX,
    startMidY: midY,
    curMidX: midX,
    curMidY: midY,
    scale: 1,
  };
}

function handleTouchMove(event: TouchEvent) {
  const state = pinchState.value;
  if (!state || event.touches.length !== 2) return;
  event.preventDefault();
  const { distance, midX, midY } = touchMetrics(event.touches);
  const clampedZoom = Math.max(
    0.1,
    Math.min(2, state.startZoom * (distance / state.startDistance)),
  );
  pinchState.value = {
    ...state,
    curMidX: midX,
    curMidY: midY,
    scale: clampedZoom / state.startZoom,
  };
}

function handleTouchEnd(event: TouchEvent) {
  const state = pinchState.value;
  if (!state || event.touches.length >= 2) return;
  pinchState.value = undefined;
  const nextZoom =
    Math.round(Math.max(0.1, Math.min(2, state.startZoom * state.scale)) * 100) / 100;
  const container = scroller.value;
  const pagesEl = pagesContainer.value;
  if (nextZoom !== props.zoom && container && pagesEl) {
    const actualScale = nextZoom / state.startZoom;
    const containerRect = container.getBoundingClientRect();
    pendingPinchScroll = {
      left: Math.max(
        0,
        pagesEl.offsetLeft + state.originX * actualScale - (state.curMidX - containerRect.left),
      ),
      top: Math.max(
        0,
        pagesEl.offsetTop + state.originY * actualScale - (state.curMidY - containerRect.top),
      ),
    };
    emit('zoom', nextZoom);
  }
}

watch(
  () => props.zoom,
  async () => {
    const pinchScroll = pendingPinchScroll;
    pendingPinchScroll = undefined;
    await nextTick();
    if (pinchScroll && scroller.value) {
      scroller.value.scrollTo({
        left: pinchScroll.left,
        top: pinchScroll.top,
        behavior: 'instant',
      });
      trackScroll();
      return;
    }
    await scrollToPage(current.value);
  },
);
onMounted(() => {
  trackScroll();
  const container = scroller.value;
  if (!container) return;
  container.addEventListener('touchstart', handleTouchStart, { passive: false });
  container.addEventListener('touchmove', handleTouchMove, { passive: false });
  container.addEventListener('touchend', handleTouchEnd);
  container.addEventListener('touchcancel', handleTouchEnd);
});
onUnmounted(() => {
  cancelAnimationFrame(frame);
  cancelDrag();
  const container = scroller.value;
  if (!container) return;
  container.removeEventListener('touchstart', handleTouchStart);
  container.removeEventListener('touchmove', handleTouchMove);
  container.removeEventListener('touchend', handleTouchEnd);
  container.removeEventListener('touchcancel', handleTouchEnd);
});
defineExpose({
  scrollToPage,
  revealDraft() {
    scroller.value
      ?.querySelector('.inline-toolbar')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  },
  startPaletteDrag: (field: Placement, event: PointerEvent) => startDrag(field, event, true),
});
</script>
<template>
  <div ref="scroller" class="document-scroll" @scroll.passive="trackScroll">
    <div ref="pagesContainer" class="document-pages" :style="pinchStyle">
      <section
        v-for="number in pages"
        :key="number"
        :ref="(element) => setElement(number, element)"
        class="page-shell"
        :data-page="number"
        :style="{
          width: pageSize(number).width * zoom + 'px',
          height: pageSize(number).height * zoom + 'px',
        }"
      >
        <DocumentPage
          v-if="mounted.has(number)"
          v-bind="$attrs"
          :source="source"
          :page="number"
          :zoom="zoom"
          :mode="mode"
          :selected="selected"
          :selected-page="selectedPage"
          :draft="number === selectedPage ? draft : undefined"
          :dirty="number === selectedPage && dirty"
          :fields="fields"
          :selected-field="selectedField"
          :dragging-id="dragState?.moved ? dragState.field.id : undefined"
          :busy="busy"
          :inspect="inspect"
          @move-start="startDrag"
          @update="emit('update', $event)"
          @size="(width, height) => recordSize(number, width, height)"
          @error="emit('error', $event)"
        />
        <div v-else class="unrendered-page">第 {{ number }} 页</div>
        <span class="page-number-label">{{ number }}</span>
      </section>
    </div>
  </div>
  <Teleport to="body">
    <div
      v-if="dragState && dragPreview"
      class="component-drag-preview"
      :class="{ 'outside-page': !dragPreview.valid }"
      :style="{
        left: dragPreview.left + 'px',
        top: dragPreview.top + 'px',
        width: dragPreview.field.width + 'px',
        height: dragPreview.field.height + 'px',
        transform: `scale(${zoom})`,
      }"
    >
      <span
        v-if="dragState.fromPalette"
        class="palette-drag-label"
        :style="{ transform: 'scale(' + 1 / zoom + ')' }"
      >
        {{ dragPreview.valid ? placementLabels[dragState.field.kind] : '松开取消' }}
      </span>
      <div
        v-else-if="dragState.field.kind === 'text'"
        class="placed-text-display"
        :style="{
          fontFamily: fontFamily(dragState.field.fontId, dragState.field),
          fontWeight: fontAppearance(dragState.field.fontId, dragState.field).syntheticBold
            ? 700
            : 400,
          fontStyle: fontAppearance(dragState.field.fontId, dragState.field).italic
            ? 'italic'
            : 'normal',
          fontSize: dragState.fontSize + 'px',
          lineHeight: dragState.fontSize * 1.4 + 'px',
          color: dragState.field.color,
        }"
      >
        {{ dragState.field.text || '双击输入文字' }}
      </div>
      <img
        v-else-if="dragState.field.image"
        :src="dragState.field.image"
        :alt="placementLabels[dragState.field.kind]"
      />
      <div v-else class="placed-placeholder">{{ placementLabels[dragState.field.kind] }}</div>
    </div>
  </Teleport>
</template>
