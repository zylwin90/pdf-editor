<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, shallowRef, useTemplateRef, watch } from 'vue';
import { Copy, Pencil, Stamp, PenLine, Trash2 } from 'lucide-vue-next';
import { ensureFont, fontAppearance, fontFamily } from '../composables/fonts';
import {
  placementLabels,
  textLayout,
  type Placement,
  type PlacementKind,
} from '../composables/placements';
const props = defineProps<{
  fields: Placement[];
  page: number;
  zoom: number;
  pageWidth: number;
  pageHeight: number;
  selected: string;
  disabled: boolean;
  draggingId?: string;
  placementKind?: PlacementKind;
}>();
const emit = defineEmits<{
  select: [id: string];
  update: [field: Placement];
  remove: [id: string];
  duplicate: [id: string];
  moveStart: [field: Placement, event: PointerEvent];
  configure: [field: Placement];
  create: [kind: PlacementKind, x: number, y: number];
  error: [message: string];
}>();
const root = useTemplateRef<HTMLDivElement>('root');
const editingId = shallowRef('');
const contextMenu = shallowRef<{ id: string; x: number; y: number; touch: boolean }>();
const menuField = computed(() => props.fields.find((field) => field.id === contextMenu.value?.id));
const menuAction = computed(() => {
  const field = menuField.value;
  if (!field) return '';
  if (field.kind === 'text') return '文字属性';
  if (field.kind === 'stamp') return field.image ? '更换签章' : '上传签章';
  return field.image ? '重新签名' : '手写签名';
});
const menuElement = useTemplateRef<HTMLDivElement>('menuElement');
const menuButton = useTemplateRef<HTMLButtonElement>('menuButton');
function closeMenu() {
  contextMenu.value = undefined;
}

async function openMenu(event: MouseEvent, field: Placement) {
  if (props.disabled) return;
  if (touchInput) return; // The hold timer handles touch without the native callout.
  emit('select', field.id);
  contextMenu.value = {
    id: field.id,
    touch: false,
    x: Math.max(8, Math.min(event.clientX, window.innerWidth - 168)),
    y: Math.max(8, Math.min(event.clientY, window.innerHeight - 92)),
  };
  await nextTick();
  menuButton.value?.focus({ preventScroll: true });
}

async function showTouchMenu(field: Placement, element: HTMLElement) {
  const rect = element.getBoundingClientRect();
  contextMenu.value = { id: field.id, x: 0, y: 0, touch: true };
  await nextTick();
  const menu = menuElement.value;
  if (!menu || contextMenu.value?.id !== field.id) return;
  const above = rect.top - menu.offsetHeight - 12;
  contextMenu.value = {
    id: field.id,
    touch: true,
    x: Math.max(
      8,
      Math.min(
        rect.left + (rect.width - menu.offsetWidth) / 2,
        window.innerWidth - menu.offsetWidth - 8,
      ),
    ),
    y: Math.max(
      8,
      Math.min(above >= 8 ? above : rect.bottom + 12, window.innerHeight - menu.offsetHeight - 8),
    ),
  };
}

function configureFromMenu() {
  if (menuField.value && !props.disabled) emit('configure', menuField.value);
  closeMenu();
}

function copyFromMenu() {
  if (contextMenu.value && !props.disabled) emit('duplicate', contextMenu.value.id);
  closeMenu();
}

function removeFromMenu() {
  if (contextMenu.value && !props.disabled) emit('remove', contextMenu.value.id);
  closeMenu();
}

function outsideMenu(event: PointerEvent) {
  if (press && event.pointerId !== press.event.pointerId) cancelPress();
  if (!(event.target instanceof Element) || !event.target.closest('.component-context-menu'))
    closeMenu();
}

function menuKey(event: KeyboardEvent) {
  if (event.key === 'Escape') closeMenu();
}

function resetInteractions() {
  cancelPress();
  lastTap = undefined;
  closeMenu();
}
watch(() => [props.page, props.disabled, props.zoom], resetInteractions);
watch(
  () => props.fields,
  () => {
    if (contextMenu.value && !props.fields.some((field) => field.id === contextMenu.value!.id))
      closeMenu();
  },
);
onMounted(() => {
  document.addEventListener('pointerdown', outsideMenu, true);
  document.addEventListener('keydown', menuKey);
  document.addEventListener('scroll', resetInteractions, true);
  window.addEventListener('resize', resetInteractions);
  window.addEventListener('blur', resetInteractions);
});
onUnmounted(() => {
  document.removeEventListener('pointerdown', outsideMenu, true);
  document.removeEventListener('keydown', menuKey);
  document.removeEventListener('scroll', resetInteractions, true);
  window.removeEventListener('resize', resetInteractions);
  window.removeEventListener('blur', resetInteractions);
  cancelPress();
});
const currentFields = computed(() => props.fields.filter((field) => field.page === props.page));
const fontLoaded = shallowRef(0);
const layouts = computed(() => {
  void fontLoaded.value;
  return Object.fromEntries(
    currentFields.value
      .filter((field) => field.kind === 'text')
      .map((field) => [field.id, textLayout(field)]),
  );
});
watch(
  () => currentFields.value.map((field) => [field.fontId, field.bold, field.italic, field.weight]),
  async (_fonts, _previous, onCleanup) => {
    let cancelled = false;
    onCleanup(() => {
      cancelled = true;
    });
    try {
      await Promise.all(
        currentFields.value
          .filter((field) => field.kind === 'text')
          .map((field) => ensureFont(field.fontId, field)),
      );
      if (!cancelled) fontLoaded.value++;
    } catch {
      if (!cancelled) emit('error', '字体加载失败，请检查网络后重试。');
    }
  },
  { immediate: true },
);
const corners = ['nw', 'ne', 'sw', 'se'] as const;
let touchInput = false;
let lastTap: { id: string; time: number; x: number; y: number } | undefined;
let press: { event: PointerEvent; field: Placement; canMove: boolean; timer: number } | undefined;

function cancelPress() {
  if (press) window.clearTimeout(press.timer);
  press = undefined;
}

// Some mobile browsers start text selection before dispatching contextmenu.
// The field uses pointer events, while the active textarea needs native touch editing.
function guardFieldTouch(event: TouchEvent) {
  if (event.touches.length !== 1 || event.target instanceof HTMLTextAreaElement) return;
  if (event.cancelable) event.preventDefault();
}

function startPress(event: PointerEvent, field: Placement, canMove: boolean) {
  const element = event.currentTarget as HTMLElement;
  element.setPointerCapture(event.pointerId);
  const timer = window.setTimeout(() => {
    press = undefined;
    lastTap = undefined;
    if (!props.disabled && props.selected === field.id) void showTouchMenu(field, element);
  }, 480);
  press = { event, field, canMove, timer };
}

function finishPress(event: PointerEvent) {
  if (!press || press.event.pointerId !== event.pointerId) return;
  const { field } = press;
  cancelPress();
  const { clientX: x, clientY: y, timeStamp: time } = event;
  if (
    lastTap?.id === field.id &&
    time - lastTap.time <= 350 &&
    Math.hypot(x - lastTap.x, y - lastTap.y) <= 24
  ) {
    lastTap = undefined;
    void activate(field);
  } else {
    lastTap = { id: field.id, time, x, y };
  }
}

let gesture: { field: Placement; x: number; y: number; corner?: string } | undefined;
function start(event: PointerEvent, field: Placement, corner?: string) {
  if (props.disabled || !event.isPrimary) return;
  touchInput =
    event.pointerType === 'touch' ||
    (event.button === 0 && window.matchMedia('(max-width: 768px)').matches);
  if (event.button !== 0) return;
  const canMove = props.selected === field.id;
  event.preventDefault();
  event.stopPropagation();
  emit('select', field.id);
  editingId.value = '';
  if (touchInput && !corner) {
    startPress(event, field, canMove);
    return;
  }
  lastTap = undefined;
  if (!corner) {
    emit('moveStart', field, event);
    return;
  }
  gesture = { field: { ...field }, x: event.clientX, y: event.clientY, corner };
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
}

function move(event: PointerEvent) {
  if (press && event.pointerId === press.event.pointerId) {
    const { event: down, field, canMove } = press;
    if (Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) < 8) return;
    cancelPress();
    lastTap = undefined;
    // Start movement only after the finger leaves the tap area. Unselected fields allow scrolling.
    if (canMove) emit('moveStart', field, down);
    return;
  }
  if (!gesture) return;
  const { field, corner } = gesture;
  const dx = (event.clientX - gesture.x) / props.zoom;
  const dy = (event.clientY - gesture.y) / props.zoom;
  if (Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) < 3) return;
  const next = { ...field };
  if (!corner) {
    next.x = Math.max(0, Math.min(props.pageWidth - field.width, field.x + dx));
    next.y = Math.max(0, Math.min(props.pageHeight - field.height, field.y + dy));
  } else {
    const minHeight = field.kind === 'text' ? 16 : 24;
    const left = corner.includes('w')
      ? Math.max(0, Math.min(field.x + field.width - 40, field.x + dx))
      : field.x;
    const top = corner.includes('n')
      ? Math.max(0, Math.min(field.y + field.height - minHeight, field.y + dy))
      : field.y;
    const right = corner.includes('e')
      ? Math.min(props.pageWidth, Math.max(left + 40, field.x + field.width + dx))
      : field.x + field.width;
    const bottom = corner.includes('s')
      ? Math.min(props.pageHeight, Math.max(top + minHeight, field.y + field.height + dy))
      : field.y + field.height;
    Object.assign(next, { x: left, y: top, width: right - left, height: bottom - top });
  }
  emit('update', next);
}

function end() {
  gesture = undefined;
  cancelPress();
}

async function activate(field: Placement) {
  if (props.disabled) return;
  emit('select', field.id);
  if (field.kind !== 'text') {
    emit('configure', field);
    return;
  }
  editingId.value = field.id;
  await nextTick();
  root.value
    ?.querySelector<HTMLTextAreaElement>(`[data-field="${field.id}"]`)
    ?.focus({ preventScroll: true });
}

function input(event: Event, field: Placement) {
  emit('update', { ...field, text: (event.target as HTMLTextAreaElement).value });
}

function drop(event: DragEvent) {
  const kind = event.dataTransfer?.getData('application/x-paper-component');
  if (!['text', 'stamp', 'signature'].includes(kind ?? '') || props.disabled) return;
  event.preventDefault();
  event.stopPropagation();
  const rect = root.value!.getBoundingClientRect();
  let offset = { x: 0, y: 0 };
  try {
    const value = JSON.parse(
      event.dataTransfer?.getData('application/x-paper-component-offset') || '{}',
    );
    if (Number.isFinite(value.x) && Number.isFinite(value.y)) offset = value;
  } catch {
    /* External drags have no component offset. */
  }
  emit(
    'create',
    kind as PlacementKind,
    (event.clientX - rect.left) / props.zoom - offset.x,
    (event.clientY - rect.top) / props.zoom - offset.y,
  );
}

function placeAt(event: MouseEvent) {
  if (!props.placementKind || props.disabled || event.target !== root.value) return;
  const rect = root.value!.getBoundingClientRect();
  emit(
    'create',
    props.placementKind,
    (event.clientX - rect.left) / props.zoom,
    (event.clientY - rect.top) / props.zoom,
  );
}
</script>

<template>
  <div
    ref="root"
    class="placement-layer"
    :class="{ disabled }"
    @dragover.prevent.stop
    @drop="drop"
    @click="placeAt"
  >
    <div
      v-for="field in currentFields"
      :key="field.id"
      class="placed-field"
      :class="{
        selected: field.id === selected,
        'drag-source': field.id === draggingId,
        'field-empty': field.kind === 'text' ? !field.text : !field.image,
      }"
      :style="{
        left: field.x * zoom + 'px',
        top: field.y * zoom + 'px',
        width: field.width + 'px',
        height: field.height + 'px',
        transform: `scale(${zoom})`,
      }"
      @pointerdown="start($event, field)"
      @pointermove="move"
      @pointerup="finishPress"
      @pointercancel="end"
      @lostpointercapture="end"
      @touchstart="guardFieldTouch"
      @selectstart.prevent
      @click.stop
      @dblclick.stop="!touchInput && activate(field)"
      @contextmenu.prevent.stop="openMenu($event, field)"
    >
      <template v-if="field.kind === 'text'">
        <textarea
          v-if="editingId === field.id && selected === field.id"
          :data-field="field.id"
          class="placed-text-input"
          :value="field.text"
          placeholder="输入文字"
          :disabled="disabled"
          :style="{
            fontFamily: fontFamily(field.fontId, field),
            fontWeight: fontAppearance(field.fontId, field).weight,
            fontStyle: fontAppearance(field.fontId, field).italic ? 'italic' : 'normal',
            fontSize: layouts[field.id]!.size + 'px',
            color: field.color,
            lineHeight: layouts[field.id]!.size * 1.4 + 'px',
          }"
          @pointerdown.stop
          @pointermove.stop
          @pointerup.stop
          @selectstart.stop
          @dblclick.stop
          @contextmenu.stop
          @input="input($event, field)"
          @compositionend="input($event, field)"
          @blur="editingId = ''"
          @keydown.esc.stop="editingId = ''"
        />
        <div
          v-else
          class="placed-text-display"
          :style="{
            fontFamily: fontFamily(field.fontId, field),
            fontWeight: fontAppearance(field.fontId, field).weight,
            fontStyle: fontAppearance(field.fontId, field).italic ? 'italic' : 'normal',
            fontSize: layouts[field.id]!.size + 'px',
            color: field.text ? field.color : '#7b8f9f',
            lineHeight: layouts[field.id]!.size * 1.4 + 'px',
          }"
        >
          {{ field.text || '双击输入文字' }}
        </div>
      </template>
      <img
        v-else-if="field.image"
        :src="field.image"
        :alt="placementLabels[field.kind]"
        draggable="false"
      />
      <div v-else class="placed-placeholder">
        <component :is="field.kind === 'stamp' ? Stamp : PenLine" :size="25" />
        <span>{{ field.kind === 'stamp' ? '双击上传签章' : '双击手写签名' }}</span>
      </div>
      <button
        v-for="corner in corners"
        v-show="field.id === selected"
        :key="corner"
        type="button"
        class="field-handle"
        :class="corner"
        :aria-label="`调整组件大小 ${corner}`"
        :disabled="disabled"
        @click.stop
        @pointerdown="start($event, field, corner)"
        @pointermove="move"
        @pointerup="end"
        @pointercancel="end"
        @lostpointercapture="end"
      />
    </div>
  </div>
  <Teleport to="body">
    <div
      v-if="contextMenu"
      ref="menuElement"
      class="component-context-menu"
      :class="{ 'touch-menu': contextMenu.touch }"
      role="menu"
      aria-label="组件操作"
      :style="{ left: contextMenu.x + 'px', top: contextMenu.y + 'px' }"
      @contextmenu.prevent
      @selectstart.prevent
    >
      <button
        v-if="contextMenu.touch && menuField"
        type="button"
        role="menuitem"
        @click="configureFromMenu"
      >
        <Pencil :size="16" />
        {{ menuAction }}
      </button>
      <button ref="menuButton" type="button" role="menuitem" @click="copyFromMenu">
        <Copy :size="15" />
        {{ contextMenu.touch ? '复制' : '复制组件' }}
      </button>
      <button type="button" role="menuitem" class="menu-delete" @click="removeFromMenu">
        <Trash2 :size="15" />
        {{ contextMenu.touch ? '删除' : '删除组件' }}
      </button>
    </div>
  </Teleport>
</template>
