<script setup lang="ts">
import {
  computed,
  nextTick,
  onMounted,
  onUnmounted,
  ref,
  shallowRef,
  useTemplateRef,
  watch,
} from 'vue';
import {
  Eye,
  Download,
  Type,
  TextCursorInput,
  Minus,
  Plus,
  X,
  Stamp,
  MoreHorizontal,
  Maximize2,
  PenLine,
  Undo2,
  Redo2,
} from 'lucide-vue-next';
import DocumentViewport from './DocumentViewport.vue';
import PageThumbnails from './PageThumbnails.vue';
import SignatureDialog from './SignatureDialog.vue';
import OutputPreviewDialog from './OutputPreviewDialog.vue';
import BrandLogo from './BrandLogo.vue';
import FontPicker from './FontPicker.vue';
import TextStyleButtons from './TextStyleButtons.vue';
import FontWeightPicker from './FontWeightPicker.vue';
import {
  defaultFontId,
  ensureBaseFont,
  ensureFont,
  fontAppearance,
  fontDisplayName,
  readableFontName,
  weightLabel,
  resolveFontId,
} from '../composables/fonts';
import { usePdfEditor } from '../composables/usePdfEditor';
import { confirmDialog } from '../composables/confirmDialog';
import { promptSystemFontsOnGesture } from '../composables/localFonts';
import { showError, showInfo, showWarning } from '../composables/toast';
import {
  placementLabels,
  createPlacementId,
  placementSize,
  growTextBox,
  textLayout,
  type Placement,
  type PlacementKind,
} from '../composables/placements';
import type { InlineEditDraft, TextRegion } from '../composables/pdfContent';

const compact = ref(false);
const thumbnailsOpen = ref(true);
const headerMenuOpen = ref(false);
async function mobileExport(previewOnly = false) {
  headerMenuOpen.value = false;
  await exportFile(previewOnly);
}
const mobilePanel = ref<'pages' | 'tools' | 'properties' | ''>('');
const placementKind = ref<PlacementKind>();
let lastWindowWidth = 0;
async function fitPage() {
  if (!pdf.value) return;
  const source = pdf.value;
  const first = await source.getPage(page.value);
  if (source !== pdf.value) return;
  const container = document.querySelector('.document-scroll');
  if (container)
    zoom.value = Math.max(
      0.1,
      Math.min(2, (container.clientWidth - 24) / first.getViewport({ scale: 1 }).width),
    );
}

function responsiveLayout() {
  compact.value = window.innerWidth <= 768;
  if (window.innerWidth !== lastWindowWidth) {
    lastWindowWidth = window.innerWidth;
    if (compact.value) void nextTick(fitPage);
  }
}

function choosePlacement(kind: PlacementKind) {
  if (!compact.value) return;
  if (mode.value !== 'add') setMode('add');
  if (mode.value !== 'add') return;
  placementKind.value = kind;
  mobilePanel.value = '';
}

function selectField(id: string) {
  selectedFieldId.value = id;
  placementKind.value = undefined;
}

const {
  pdf,
  outputPreviewUrl,
  outputPreviewPdf,
  closeOutputPreview,
  name,
  page,
  busy,
  revisions,
  redoStack,
  open,
  inspect,
  apply,
  undo,
  redo,
  download,
} = usePdfEditor();
const fileInput = useTemplateRef<HTMLInputElement>('fileInput');
const imageInput = useTemplateRef<HTMLInputElement>('imageInput');
const viewport = useTemplateRef<InstanceType<typeof DocumentViewport>>('viewport');
const documentId = shallowRef(0);
const selectedPage = shallowRef(1);
const mode = shallowRef<'edit' | 'add'>('add');
const zoom = shallowRef(1.2);
const selected = shallowRef<TextRegion>();
const text = shallowRef('');
const size = shallowRef(16);
const color = shallowRef('#222222');
const fontChoice = shallowRef('auto');
const textBold = shallowRef(false);
const textItalic = shallowRef(false);
const textWeight = shallowRef<number | null>(null);

function chooseOriginalFont(id: string) {
  fontChoice.value = id;
}

function chooseTextWeight(weight: number | null) {
  textWeight.value = weight;
  textBold.value = weight === null ? (selected.value?.bold ?? false) : weight >= 600;
}

function chooseTextBold(bold: boolean) {
  textBold.value = bold;
  textWeight.value = bold ? 700 : 400;
}

function chooseFieldWeight(weight: number | null) {
  if (!selectedField.value) return;
  selectedField.value.weight = weight ?? 400;
  selectedField.value.bold = (weight ?? 400) >= 600;
}

function chooseFieldFont(id: string) {
  if (!selectedField.value) return;
  const appearance = fontAppearance(selectedField.value.fontId, selectedField.value);
  selectedField.value.fontId = id;
  selectedField.value.weight = appearance.weight;
  selectedField.value.bold = appearance.bold;
  selectedField.value.italic = appearance.italic;
}
const dirty = computed(
  () =>
    !!selected.value &&
    (text.value !== selected.value.text ||
      size.value !== selected.value.size ||
      color.value !== selected.value.color ||
      fontChoice.value !== 'auto' ||
      textBold.value !== selected.value.bold ||
      textItalic.value !== selected.value.italic ||
      textWeight.value !== selected.value.weight),
);
const inlineDraft = computed<InlineEditDraft | undefined>(() =>
  selected.value
    ? {
        regionId: selected.value.id,
        text: text.value,
        size: size.value,
        color: color.value,
        fontId: fontChoice.value,
        bold: textBold.value,
        italic: textItalic.value,
        weight: textWeight.value,
      }
    : undefined,
);
function updateInlineDraft(patch: Partial<InlineEditDraft>) {
  if (patch.text !== undefined) text.value = patch.text;
  if (patch.size !== undefined) size.value = patch.size;
  if (patch.color !== undefined) color.value = patch.color;
  if (patch.fontId !== undefined) fontChoice.value = patch.fontId;
  if (patch.weight !== undefined) textWeight.value = patch.weight;
  if (patch.bold !== undefined) textBold.value = patch.bold;
  if (patch.italic !== undefined) textItalic.value = patch.italic;
}
const dragging = shallowRef(false);
const fields = ref<Placement[]>([]);
const selectedFieldId = shallowRef('');
const selectedField = computed(() =>
  fields.value.find((field) => field.id === selectedFieldId.value),
);
const signatureId = shallowRef('');
let imageTargetId = '';
const palette = [
  { kind: 'text', icon: Type, hint: '拖入后双击填写' },
  { kind: 'stamp', icon: Stamp, hint: '上传签章图片' },
  { kind: 'signature', icon: PenLine, hint: '现场手写签名' },
] as const;

function reset() {
  selected.value = undefined;
  text.value = '';
}

function canLeaveDraft() {
  if (busy.value) return false;
  if (!dirty.value) return true;
  mobilePanel.value = '';
  viewport.value?.revealDraft();
  showInfo('原文还有未保存的修改，请点 ✓ 保存或点 × 取消。');
  return false;
}

function setMode(next: 'edit' | 'add') {
  if (next === mode.value || !canLeaveDraft()) return;
  if (next === 'edit') promptSystemFontsOnGesture();
  reset();
  mode.value = next;
  selectedFieldId.value = '';
}

function select(region: TextRegion, number: number) {
  if (selected.value?.id === region.id && selectedPage.value === number) return;
  if (!canLeaveDraft()) return;
  promptSystemFontsOnGesture();
  selectedPage.value = number;
  fontChoice.value = 'auto';
  textBold.value = region.bold;
  textItalic.value = region.italic;
  textWeight.value = region.weight;
  selected.value = region;
  text.value = region.text;
  size.value = region.size;
  color.value = region.color;
}

async function save() {
  if (!selected.value || !inlineDraft.value || busy.value) return;
  if (!dirty.value) return reset();
  const [x, y] = selected.value.origin;
  const ok = await apply({ ...inlineDraft.value, x, y }, selectedPage.value);
  if (ok) reset();
}

async function openFile(file?: File) {
  dragging.value = false;
  if (!file || busy.value) return;
  if (
    (revisions.value.length || fields.value.length || dirty.value) &&
    !(await confirmDialog(
      '打开新文件将清除当前组件和修改，请先导出需要保留的内容。是否继续？',
      '打开新文件',
      '继续打开',
    ))
  )
    return;
  if (await open(file)) {
    reset();
    fields.value = [];
    selectedFieldId.value = '';
    signatureId.value = '';
    mode.value = 'add';
    documentId.value++;
    zoom.value = 1.2;
    mobilePanel.value = '';
    placementKind.value = undefined;
    if (compact.value) await nextTick(fitPage);
  }
}

function fileChange(event: Event) {
  const input = event.target as HTMLInputElement;
  void openFile(input.files?.[0]);
  input.value = '';
}

function dragOver(event: DragEvent) {
  if (event.dataTransfer?.types.includes('Files')) {
    event.preventDefault();
    dragging.value = true;
  }
}

function drop(event: DragEvent) {
  if (!event.dataTransfer?.files.length) return;
  event.preventDefault();
  void openFile(event.dataTransfer.files[0]);
}

function startPaletteDrag(event: DragEvent, kind: PlacementKind) {
  const size = placementSize(kind);
  const width = size.width * zoom.value;
  const height = size.height * zoom.value;
  const ghost = document.createElement('div');
  ghost.textContent = placementLabels[kind];
  Object.assign(ghost.style, {
    position: 'fixed',
    left: '-10000px',
    top: '0',
    width: width + 'px',
    height: height + 'px',
    boxSizing: 'border-box',
    border: '1px solid #1677ff',
    background: '#f4f9ff',
    color: '#1677ff',
    fontSize: 16 * zoom.value + 'px',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    pointerEvents: 'none',
  });
  document.body.appendChild(ghost);
  event.dataTransfer!.setData('application/x-paper-component', kind);
  event.dataTransfer!.setData(
    'application/x-paper-component-offset',
    JSON.stringify({
      x: size.width / 2,
      y: size.height / 2,
    }),
  );
  event.dataTransfer!.setDragImage(ghost, width / 2, height / 2);
  event.dataTransfer!.effectAllowed = 'copy';
  setTimeout(() => ghost.remove(), 0);
}

function emptyField(kind: PlacementKind): Placement {
  return {
    id: createPlacementId(),
    kind,
    page: page.value,
    x: 0,
    y: 0,
    ...placementSize(kind),
    text: '',
    size: 16,
    color: '#222222',
    fontId: defaultFontId,
    weight: 400,
  };
}

function startMobilePlacement(event: PointerEvent, kind: PlacementKind) {
  if (!compact.value || !event.isPrimary || event.button !== 0 || busy.value) return;
  viewport.value?.startPaletteDrag(emptyField(kind), event);
}

function addField(field: Placement) {
  if (mode.value !== 'add') setMode('add');
  if (!pdf.value || busy.value || mode.value !== 'add') return;
  fields.value.push(field);
  selectField(field.id);
}

async function createField(kind: PlacementKind, x = 50, y = 70, pageNumber = page.value) {
  if (!pdf.value || busy.value || mode.value !== 'add') return;
  const document = pdf.value;
  const source = await document.getPage(pageNumber);
  if (document !== pdf.value) return;
  const viewport = source.getViewport({ scale: 1 });
  const field = emptyField(kind);
  field.page = pageNumber;
  field.width = Math.min(viewport.width, field.width);
  field.height = Math.min(viewport.height, field.height);
  field.x = Math.max(0, Math.min(viewport.width - field.width, x));
  field.y = Math.max(0, Math.min(viewport.height - field.height, y));
  addField(field);
}

function updateField(field: Placement) {
  if (busy.value) return;
  fields.value = fields.value.map((item) => (item.id === field.id ? growTextBox(field) : item));
}

// The property panel edits fields directly; keep its text and font edits in sync too.
watch(
  () =>
    fields.value.map((field) => [
      field.id,
      field.text,
      field.size,
      field.width,
      field.fontId,
      field.bold,
      field.italic,
      field.weight,
    ]),
  () => {
    for (const field of fields.value) {
      const grown = growTextBox(field);
      if (grown !== field) field.height = grown.height;
    }
  },
  { flush: 'sync' },
);

function removeField(id: string) {
  if (busy.value) return;
  fields.value = fields.value.filter((field) => field.id !== id);
  if (selectedFieldId.value === id) selectedFieldId.value = '';
}

async function duplicateField(id = selectedFieldId.value) {
  const field = fields.value.find((item) => item.id === id);
  if (!field || !pdf.value || busy.value) return;
  const source = await pdf.value.getPage(field.page);
  const viewport = source.getViewport({ scale: 1 });
  const copy = {
    ...field,
    id: createPlacementId(),
    x: Math.min(viewport.width - field.width, field.x + 15),
    y: Math.min(viewport.height - field.height, field.y + 15),
  };
  fields.value.push(copy);
  selectedFieldId.value = copy.id;
}

function configure(field: Placement) {
  if (busy.value) return;
  selectField(field.id);
  if (field.kind === 'text' && compact.value) mobilePanel.value = 'properties';
  if (field.kind === 'stamp') {
    imageTargetId = field.id;
    imageInput.value?.click();
  }
  if (field.kind === 'signature') signatureId.value = field.id;
}

async function uploadImage(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  const id = imageTargetId;
  input.value = '';
  if (!file) return;
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
    showWarning('请选择 PNG、JPG 或 WebP 签章图片。');
    return;
  }
  if (file.size > 20 * 1024 * 1024) {
    showWarning('签章图片不能超过 20 MB。');
    return;
  }
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 2048 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const target = fields.value.find((field) => field.id === id);
    if (target) updateField({ ...target, image: canvas.toDataURL('image/png') });
  } catch {
    showError('无法读取签章图片，请更换图片后重试。');
  }
}

function saveSignature(image: string) {
  const target = fields.value.find((field) => field.id === signatureId.value);
  if (target) updateField({ ...target, image });
  signatureId.value = '';
}

async function navigate(number: number) {
  await viewport.value?.scrollToPage(number);
  mobilePanel.value = '';
}

const useCanvasPreview = computed(
  () => compact.value || /Android|iPhone|iPad|iPod|MicroMessenger/i.test(navigator.userAgent),
);
async function exportFile(previewOnly = false) {
  if (!canLeaveDraft()) return;
  const missing = fields.value.filter((field) =>
    field.kind === 'text' ? !field.text.trim() : !field.image,
  );
  if (missing.length) {
    showWarning(`还有 ${missing.length} 个组件未填写，请填写或删除后导出。`);
    return;
  }
  try {
    const textFields = fields.value.filter((field) => field.kind === 'text');
    if (textFields.length) {
      await ensureBaseFont();
      await Promise.all(
        [...new Set(textFields.map((field) => resolveFontId(field.fontId, undefined, field)))].map(
          (id) => ensureFont(id),
        ),
      );
    }
    const output = fields.value.map((field) => ({
      ...field,
      ...(field.kind === 'text' ? textLayout(field) : {}),
    }));
    await download(output, previewOnly, previewOnly && useCanvasPreview.value);
  } catch (cause) {
    showError(cause instanceof Error ? cause.message : '导出失败，请重试。');
  }
}

function beforeUnload(event: BeforeUnloadEvent) {
  if (revisions.value.length || dirty.value || fields.value.length) {
    event.preventDefault();
    event.returnValue = '';
  }
}

function handleGlobalKeydown(event: KeyboardEvent) {
  if (busy.value || dirty.value || !pdf.value) return;
  const target = event.target as HTMLElement | null;
  if (
    target &&
    (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable)
  ) {
    return;
  }
  const mod = event.ctrlKey || event.metaKey;
  if (!mod || event.altKey) return;
  const key = event.key.toLowerCase();
  if (key === 'z' && !event.shiftKey) {
    if (revisions.value.length) {
      event.preventDefault();
      reset();
      void undo();
    }
  } else if ((key === 'z' && event.shiftKey) || key === 'y') {
    if (redoStack.value.length) {
      event.preventDefault();
      reset();
      void redo();
    }
  }
}

onMounted(() => {
  responsiveLayout();
  window.addEventListener('resize', responsiveLayout);
  window.addEventListener('beforeunload', beforeUnload);
  window.addEventListener('keydown', handleGlobalKeydown);
});
onUnmounted(() => {
  window.removeEventListener('beforeunload', beforeUnload);
  window.removeEventListener('resize', responsiveLayout);
  window.removeEventListener('keydown', handleGlobalKeydown);
});
</script>

<template>
  <div class="editor" @dragover="dragOver" @drop="drop">
    <input ref="fileInput" type="file" accept=".pdf,application/pdf" hidden @change="fileChange" />
    <input
      ref="imageInput"
      type="file"
      accept="image/png,image/jpeg,image/webp"
      hidden
      @change="uploadImage"
    />
    <header class="header">
      <div class="brand">
        <BrandLogo :size="28" />
        <strong>指尖PDF</strong>
      </div>
      <button
        class="filename filename-open"
        :disabled="busy"
        title="点击打开或更换 PDF"
        @click="fileInput?.click()"
      >
        {{ name || '打开一份 PDF，开始编辑' }}
      </button>
      <nav v-if="pdf && !compact" class="header-navigation" aria-label="页面导航">
        <span v-if="fields.length" class="component-count">{{ fields.length }} 个组件</span>
        <div class="top-navigation">
          <button
            class="icon-button"
            aria-label="撤销"
            title="撤销 (Ctrl+Z)"
            :disabled="busy || dirty || !revisions.length"
            @click="
              reset();
              undo();
            "
          >
            <Undo2 :size="16" />
          </button>
          <button
            class="icon-button"
            aria-label="重做"
            title="重做 (Ctrl+Shift+Z)"
            :disabled="busy || dirty || !redoStack.length"
            @click="
              reset();
              redo();
            "
          >
            <Redo2 :size="16" />
          </button>
        </div>
        <div v-if="pdf" class="top-navigation">
          <button
            class="icon-button"
            aria-label="缩小页面"
            :disabled="zoom <= 0.3"
            @click="zoom = Math.max(0.3, zoom - 0.1)"
          >
            <Minus :size="16" />
          </button>
          <span>{{ Math.round(zoom * 100) }}%</span>
          <button
            class="icon-button"
            aria-label="放大页面"
            :disabled="zoom >= 2"
            @click="zoom = Math.min(2, zoom + 0.1)"
          >
            <Plus :size="16" />
          </button>
        </div>
      </nav>
      <button v-if="!compact" class="button" :disabled="!pdf || busy" @click="exportFile(true)">
        <Eye :size="16" />
        预览
      </button>
      <button v-if="!compact" class="button primary" :disabled="!pdf || busy" @click="exportFile()">
        <Download :size="16" />
        导出 PDF
      </button>
      <div v-if="compact && pdf" class="mobile-header-more" @keydown.esc="headerMenuOpen = false">
        <button
          class="more-trigger"
          aria-label="更多操作"
          :aria-expanded="headerMenuOpen"
          aria-controls="mobile-header-menu"
          @click="headerMenuOpen = !headerMenuOpen"
        >
          <MoreHorizontal :size="24" />
        </button>
        <button
          v-if="headerMenuOpen"
          class="header-menu-mask"
          aria-label="关闭更多操作"
          @click="headerMenuOpen = false"
        />
        <div v-if="headerMenuOpen" id="mobile-header-menu" class="mobile-header-menu">
          <div class="mobile-zoom-controls">
            <button
              class="button"
              aria-label="缩小页面"
              :disabled="zoom <= 0.1"
              @click="zoom = Math.max(0.1, zoom - 0.1)"
            >
              <Minus :size="18" />
            </button>
            <button class="zoom-fit" title="适合页宽" aria-label="适合页宽" @click="fitPage">
              <span>{{ Math.round(zoom * 100) }}%</span>
              <Maximize2 :size="15" />
            </button>
            <button
              class="button"
              aria-label="放大页面"
              :disabled="zoom >= 2"
              @click="zoom = Math.min(2, zoom + 0.1)"
            >
              <Plus :size="18" />
            </button>
          </div>
          <button class="button" :disabled="busy" @click="mobileExport(true)">
            <Eye :size="17" />
            预览
          </button>
          <button
            class="button"
            :disabled="busy"
            @click="
              setMode('edit');
              headerMenuOpen = false;
              mobilePanel = '';
            "
          >
            <TextCursorInput :size="17" />
            编辑原文
          </button>
          <button class="button primary" :disabled="busy" @click="mobileExport()">
            <Download :size="17" />
            导出 PDF
          </button>
        </div>
      </div>
    </header>

    <div v-if="!pdf" class="empty">
      <BrandLogo :size="68" />
      <h1>修改原文，或放置签署组件</h1>
      <p>打开本地 PDF，文件在浏览器内处理。</p>
      <button class="button primary" :disabled="busy" @click="fileInput?.click()">
        {{ busy ? '正在打开…' : '选择 PDF 文件' }}
      </button>
    </div>
    <div
      v-else
      class="continuous-layout has-properties"
      :class="{
        'thumbnails-collapsed': !thumbnailsOpen,
        'show-pages': mobilePanel === 'pages',
        'show-tools': mobilePanel === 'tools' || mobilePanel === 'properties',
      }"
    >
      <button
        v-if="mobilePanel"
        class="mobile-panel-mask"
        aria-label="关闭面板"
        @click="mobilePanel = ''"
      />
      <PageThumbnails
        :key="documentId"
        :pdf="pdf"
        :current="page"
        @navigate="navigate"
        @close="compact ? (mobilePanel = '') : (thumbnailsOpen = false)"
      />
      <DocumentViewport
        :key="documentId"
        ref="viewport"
        :source="pdf"
        :zoom="zoom"
        :keep-page="selected ? selectedPage : undefined"
        :mode="mode"
        :selected="selected?.id ?? ''"
        :selected-page="selectedPage"
        :draft="inlineDraft"
        :dirty="dirty"
        :fields="fields"
        :selected-field="selectedFieldId"
        :placement-kind="placementKind"
        :busy="busy"
        :inspect="inspect"
        @current="page = $event"
        @zoom="zoom = $event"
        @select="select"
        @update-draft="updateInlineDraft"
        @commit="save"
        @cancel="reset"
        @field-select="selectField"
        @update="updateField"
        @remove="removeField"
        @configure="configure"
        @duplicate="duplicateField"
        @create="createField"
        @palette-start="mobilePanel = ''"
        @palette-drop="addField"
        @error="showError"
      />
      <aside class="properties-dock">
        <div class="mobile-panel-heading">
          <strong>{{ mobilePanel === 'properties' ? '编辑属性' : '添加组件' }}</strong>
          <span v-if="mobilePanel === 'tools'">拖入后双击编辑，长按操作</span>
          <button class="icon-button" aria-label="关闭工具" @click="mobilePanel = ''">
            <X :size="20" />
          </button>
        </div>
        <nav v-if="!compact || mobilePanel === 'tools'" class="dock-tools" aria-label="编辑工具">
          <button
            class="mode-button"
            :class="{ active: mode === 'add' }"
            :disabled="busy"
            @click="setMode('add')"
          >
            <Type :size="17" />
            添加组件
          </button>
          <button
            class="mode-button"
            :class="{ active: mode === 'edit' }"
            :disabled="busy"
            @click="
              setMode('edit');
              mobilePanel = '';
            "
          >
            <TextCursorInput :size="17" />
            编辑原文
          </button>
          <div v-if="mode === 'add' || compact" class="top-palette">
            <button
              v-for="item in palette"
              :key="item.kind"
              class="button palette-tool"
              :draggable="!compact && !!pdf && !busy"
              :disabled="!pdf || busy"
              :title="'拖到 PDF 页面上添加，' + item.hint"
              @dragstart="startPaletteDrag($event, item.kind)"
              @pointerdown="startMobilePlacement($event, item.kind)"
              @contextmenu="compact && $event.preventDefault()"
              @click="choosePlacement(item.kind)"
            >
              <component :is="item.icon" :size="16" />
              {{ placementLabels[item.kind] }}
            </button>
          </div>
        </nav>
        <section
          v-if="mode === 'add' && selectedField && (!compact || mobilePanel === 'properties')"
          class="top-properties"
          aria-label="组件属性"
        >
          <strong>
            {{ placementLabels[selectedField.kind] }} · 第 {{ selectedField.page }} 页
          </strong>
          <template v-if="selectedField.kind === 'text'">
            <label for="field-font">字体家族</label>
            <FontPicker
              id="field-font"
              :model-value="selectedField.fontId"
              @update:model-value="chooseFieldFont"
              :disabled="busy"
              :text-style="selectedField"
            />
            <label for="field-weight">字重</label>
            <FontWeightPicker
              id="field-weight"
              :model-value="fontAppearance(selectedField.fontId, selectedField).weight"
              :family-id="selectedField.fontId"
              :disabled="busy"
              @update:model-value="chooseFieldWeight"
            />
            <TextStyleButtons
              :bold="fontAppearance(selectedField.fontId, selectedField).bold"
              :italic="fontAppearance(selectedField.fontId, selectedField).italic"
              :disabled="busy"
              @update:bold="chooseFieldWeight($event ? 700 : 400)"
              @update:italic="selectedField.italic = $event"
            />
            <label for="field-content">内容</label>
            <textarea id="field-content" v-model="selectedField.text" rows="1" :disabled="busy" />
            <label for="field-size">字号</label>
            <input
              id="field-size"
              v-model.number="selectedField.size"
              class="size-input"
              type="number"
              min="6"
              max="144"
              :disabled="busy"
              @change="
                selectedField.size = Math.max(6, Math.min(144, Number(selectedField.size) || 16))
              "
            />
            <label for="field-color">颜色</label>
            <input id="field-color" v-model="selectedField.color" type="color" :disabled="busy" />
          </template>
          <button v-else class="button" :disabled="busy" @click="configure(selectedField)">
            {{ selectedField.kind === 'stamp' ? '上传 / 更换签章' : '重新手写签名' }}
          </button>
          <span class="field-dimensions">
            {{ Math.round(selectedField.width) }} ×
            {{ Math.round(selectedField.height) }}
          </span>
        </section>
        <section
          v-if="mode === 'edit' && selected && (!compact || mobilePanel === 'properties')"
          class="top-properties"
          aria-label="原文属性"
        >
          <strong>第 {{ selectedPage }} 页原文</strong>
          <label for="original-font">字体家族</label>
          <FontPicker
            id="original-font"
            :model-value="fontChoice"
            @update:model-value="chooseOriginalFont"
            allow-auto
            :original-font="selected.font"
            :fallback-font-id="selected.fallbackFontId"
            :disabled="busy"
            :text-style="{ weight: textWeight, bold: textBold, italic: textItalic }"
          />
          <label for="original-weight">字重</label>
          <FontWeightPicker
            id="original-weight"
            :model-value="textWeight"
            :family-id="fontChoice === 'auto' ? selected.fallbackFontId : fontChoice"
            :allow-preserve="selected.weight == null"
            :disabled="busy"
            @update:model-value="chooseTextWeight"
          />
          <TextStyleButtons
            :bold="textWeight == null ? textBold : textWeight >= 600"
            @update:bold="chooseTextBold"
            v-model:italic="textItalic"
            :disabled="busy"
          />
          <label for="content">内容</label>
          <textarea id="content" v-model="text" rows="2" :disabled="busy" />
          <label for="size">字号</label>
          <input
            id="size"
            v-model.number="size"
            class="size-input"
            type="number"
            min="6"
            max="144"
            :disabled="busy"
            @change="size = Math.max(6, Math.min(144, Number(size) || 16))"
          />
          <label for="color">颜色</label>
          <input id="color" v-model="color" type="color" :disabled="busy" />
          <small v-if="dirty" role="status">点原文工具栏的 ✓ 保存，点 × 取消。</small>
          <details class="original-font-details">
            <summary>字体详情</summary>
            <div class="original-font-info">
              <span>原文字体</span>
              <strong :title="selected.font">
                {{ fontDisplayName(selected.font) }}
              </strong>
              <small v-if="!readableFontName(selected.font)">
                PDF 未提供可识别的名称，仍会优先使用其原字体。
              </small>
              <small>
                {{ weightLabel(selected.weight)
                }}{{ selected.weight == null && selected.bold ? '（检测到加粗）' : '' }} ·
                {{ selected.italic ? '斜体' : '直立' }} · {{ selected.size.toFixed(1) }} pt
              </small>
              <small v-if="selected.strokeWidth !== undefined">
                原文描边：{{ Number(selected.strokeWidth.toFixed(3)) }} pt
              </small>
            </div>
          </details>
        </section>
      </aside>
    </div>
    <div v-if="pdf" class="mobile-action-bar">
      <template v-if="placementKind">
        <span role="status">点击 PDF 放置{{ placementLabels[placementKind] }}</span>
        <button
          class="bare-icon"
          aria-label="取消放置"
          title="取消放置"
          @click="placementKind = undefined"
        >
          <X :size="22" />
        </button>
      </template>
      <template v-else>
        <button
          class="mobile-bar-item"
          aria-label="页面缩略图"
          title="页面缩略图"
          :aria-pressed="mobilePanel === 'pages'"
          @click="mobilePanel = mobilePanel === 'pages' ? '' : 'pages'"
        >
          页面
        </button>
        <button
          class="mobile-bar-item"
          aria-label="编辑工具"
          title="编辑工具"
          :aria-pressed="mobilePanel === 'tools'"
          @click="mobilePanel = mobilePanel === 'tools' ? '' : 'tools'"
        >
          工具
        </button>
      </template>
    </div>
    <SignatureDialog
      v-if="signatureId"
      :mobile="compact"
      @save="saveSignature"
      @close="signatureId = ''"
    />
    <OutputPreviewDialog
      v-if="outputPreviewUrl"
      :url="outputPreviewUrl"
      :pdf="outputPreviewPdf"
      :canvas-mode="useCanvasPreview && !!outputPreviewPdf"
      @close="closeOutputPreview"
    />
    <div v-if="busy" class="busy-indicator" role="status">正在处理 PDF…</div>
    <div v-if="dragging" class="drop-zone" @dragleave.self="dragging = false">
      <div>
        松开以打开 PDF
        <button class="button" @click="dragging = false">取消</button>
      </div>
    </div>
  </div>
</template>
