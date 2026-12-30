<script setup lang="ts">
import {
	computed,
	nextTick,
	onMounted,
	onUnmounted,
	ref,
	shallowRef,
	useTemplateRef,
	watch
} from 'vue';
import {
	FileText,
	Eye,
	Download,
	Type,
	TextCursorInput,
	Minus,
	Plus,
	X,
	Stamp,
	PenLine
} from 'lucide-vue-next';
import DocumentViewport from './DocumentViewport.vue';
import PageThumbnails from './PageThumbnails.vue';
import SignatureDialog from './SignatureDialog.vue';
import { usePdfEditor } from '../composables/usePdfEditor';
import { confirmDialog } from '../composables/confirmDialog';
import {
	placementLabels,
	placementSize,
	growTextBox,
	textLayout,
	type Placement,
	type PlacementKind
} from '../composables/placements';
import type { TextRegion } from '../composables/pdfContent';

const compact = ref(false);
const mobilePanel = ref<'pages' | 'tools' | ''>('');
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
			Math.min(2, (container.clientWidth - 24) / first.getViewport({ scale: 1 }).width)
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
	placementKind.value = kind;
	mobilePanel.value = '';
}

function selectField(id: string) {
	selectedFieldId.value = id;
	placementKind.value = undefined;
}

function showFieldProperties() {
	if (!selectedField.value) return;
	mobilePanel.value = 'tools';
	if (selectedField.value.kind !== 'text') configure(selectedField.value);
}

const {
	pdf,
	previewPdf,
	previewBusy,
	previewError,
	preview,
	clearPreview,
	invalidatePreview,
	outputPreviewUrl,
	closeOutputPreview,
	name,
	page,
	busy,
	error,
	notice,
	revisions,
	open,
	inspect,
	apply,
	download
} = usePdfEditor();
const displayPdf = computed(() => previewPdf.value ?? pdf.value);
const fileInput = useTemplateRef<HTMLInputElement>('fileInput');
const imageInput = useTemplateRef<HTMLInputElement>('imageInput');
const contentInput = useTemplateRef<HTMLTextAreaElement>('contentInput');
const viewport = useTemplateRef<InstanceType<typeof DocumentViewport>>('viewport');
const documentId = shallowRef(0);
const selectedPage = shallowRef(1);
const mode = shallowRef<'edit' | 'add'>('add');
const zoom = shallowRef(1.2);
const selected = shallowRef<TextRegion>();
const text = shallowRef('');
const size = shallowRef(16);
const color = shallowRef('#222222');
const dirty = computed(
	() =>
		!!selected.value &&
		(text.value !== selected.value.text ||
			size.value !== selected.value.size ||
			color.value !== selected.value.color)
);
const dragging = shallowRef(false);
const fields = ref<Placement[]>([]);
const selectedFieldId = shallowRef('');
const selectedField = computed(() =>
	fields.value.find(field => field.id === selectedFieldId.value)
);
const signatureId = shallowRef('');
let imageTargetId = '';
const palette = [
	{ kind: 'text', icon: Type, hint: '拖入后双击填写' },
	{ kind: 'stamp', icon: Stamp, hint: '上传签章图片' },
	{ kind: 'signature', icon: PenLine, hint: '现场手写签名' }
] as const;
watch(
	[selected, text, size, color, busy],
	([region, content, fontSize, textColor, processing], _previous, onCleanup) => {
		invalidatePreview();
		if (!region || processing || !dirty.value) {
			clearPreview();
			return;
		}
		const timer = window.setTimeout(() => {
			void preview(
				{
					regionId: region.id,
					text: content,
					x: region.origin[0],
					y: region.origin[1],
					size: fontSize,
					color: textColor
				},
				selectedPage.value
			);
		}, 250);
		onCleanup(() => window.clearTimeout(timer));
	},
	{ flush: 'sync' }
);
function reset() {
	clearPreview();
	selected.value = undefined;
	text.value = '';
}

async function leaveDraft() {
	if (
		dirty.value &&
		!(await confirmDialog('当前原文修改尚未应用，是否放弃这次输入？', '放弃修改', '放弃修改'))
	)
		return false;
	reset();
	return true;
}

async function setMode(next: 'edit' | 'add') {
	if (busy.value || !(await leaveDraft())) return;
	mode.value = next;
	selectedFieldId.value = '';
	notice.value = '';
}

async function select(region: TextRegion, number: number) {
	if (
		(selected.value?.id === region.id && selectedPage.value === number) ||
		!(await leaveDraft())
	)
		return;
	selectedPage.value = number;
	selected.value = region;
	if (compact.value) mobilePanel.value = 'tools';
	text.value = region.text;
	size.value = region.size;
	color.value = region.color;
	await nextTick();
	contentInput.value?.focus({ preventScroll: true });
}

async function save() {
	if (!selected.value || busy.value) return;
	const region = selected.value;
	if (
		await apply(
			{
				regionId: region.id,
				text: text.value,
				x: region.origin[0],
				y: region.origin[1],
				size: size.value,
				color: color.value
			},
			selectedPage.value
		)
	) {
		reset();
		await viewport.value?.scrollToPage(selectedPage.value);
	}
}

async function openFile(file?: File) {
	dragging.value = false;
	if (!file || busy.value) return;
	if (
		(revisions.value.length || fields.value.length) &&
		!(await confirmDialog(
			'打开新文件将清除当前组件和修改，请先导出需要保留的内容。是否继续？',
			'打开新文件',
			'继续打开'
		))
	)
		return;
	if (!(await leaveDraft())) return;
	if (await open(file)) {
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
		pointerEvents: 'none'
	});
	document.body.appendChild(ghost);
	event.dataTransfer!.setData('application/x-paper-component', kind);
	event.dataTransfer!.setData(
		'application/x-paper-component-offset',
		JSON.stringify({
			x: size.width / 2,
			y: size.height / 2
		})
	);
	event.dataTransfer!.setDragImage(ghost, width / 2, height / 2);
	event.dataTransfer!.effectAllowed = 'copy';
	setTimeout(() => ghost.remove(), 0);
}

async function createField(kind: PlacementKind, x = 50, y = 70, pageNumber = page.value) {
	if (!pdf.value || busy.value || mode.value !== 'add') return;
	const document = pdf.value;
	const source = await document.getPage(pageNumber);
	if (document !== pdf.value) return;
	const viewport = source.getViewport({ scale: 1 });
	const size = placementSize(kind);
	const width = Math.min(viewport.width, size.width);
	const height = Math.min(viewport.height, size.height);
	const field: Placement = {
		id: crypto.randomUUID(),
		kind,
		page: pageNumber,
		x: Math.max(0, Math.min(viewport.width - width, x)),
		y: Math.max(0, Math.min(viewport.height - height, y)),
		width,
		height,
		text: '',
		size: 16,
		color: '#222222'
	};
	fields.value.push(field);
	selectedFieldId.value = field.id;
	placementKind.value = undefined;
}

function updateField(field: Placement) {
	if (busy.value) return;
	fields.value = fields.value.map(item => (item.id === field.id ? growTextBox(field) : item));
}

// The property panel edits fields directly; keep its text and font edits in sync too.
watch(
	() => fields.value.map(field => [field.id, field.text, field.size, field.width]),
	() => {
		for (const field of fields.value) {
			const grown = growTextBox(field);
			if (grown !== field) field.height = grown.height;
		}
	},
	{ flush: 'sync' }
);

function removeField(id: string) {
	if (busy.value) return;
	fields.value = fields.value.filter(field => field.id !== id);
	if (selectedFieldId.value === id) selectedFieldId.value = '';
}

async function duplicateField(id = selectedFieldId.value) {
	const field = fields.value.find(item => item.id === id);
	if (!field || !pdf.value || busy.value) return;
	const source = await pdf.value.getPage(field.page);
	const viewport = source.getViewport({ scale: 1 });
	const copy = {
		...field,
		id: crypto.randomUUID(),
		x: Math.min(viewport.width - field.width, field.x + 15),
		y: Math.min(viewport.height - field.height, field.y + 15)
	};
	fields.value.push(copy);
	selectedFieldId.value = copy.id;
}

function configure(field: Placement) {
	if (busy.value) return;
	selectedFieldId.value = field.id;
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
		error.value = '请选择 PNG、JPG 或 WebP 签章图片。';
		return;
	}
	if (file.size > 20 * 1024 * 1024) {
		error.value = '签章图片不能超过 20 MB。';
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
		const target = fields.value.find(field => field.id === id);
		if (target) updateField({ ...target, image: canvas.toDataURL('image/png') });
	} catch {
		error.value = '无法读取签章图片，请更换图片后重试。';
	}
}

function saveSignature(image: string) {
	const target = fields.value.find(field => field.id === signatureId.value);
	if (target) updateField({ ...target, image });
	signatureId.value = '';
}

async function navigate(number: number) {
	await viewport.value?.scrollToPage(number);
	mobilePanel.value = '';
}

async function exportFile(previewOnly = false) {
	if (dirty.value) {
		error.value = '请先应用或取消当前原文修改，再导出。';
		return;
	}
	const missing = fields.value.filter(field =>
		field.kind === 'text' ? !field.text.trim() : !field.image
	);
	if (missing.length) {
		error.value = `还有 ${missing.length} 个组件未填写，请填写或删除后导出。`;
		return;
	}
	try {
		await document.fonts.load('16px "PDF Noto Sans"');
		const output = fields.value.map(field => ({
			...field,
			...(field.kind === 'text' ? textLayout(field) : {})
		}));
		await download(output, previewOnly);
	} catch (cause) {
		error.value = cause instanceof Error ? cause.message : '导出失败，请重试。';
	}
}

function beforeUnload(event: BeforeUnloadEvent) {
	if (revisions.value.length || dirty.value || fields.value.length) {
		event.preventDefault();
		event.returnValue = '';
	}
}
onMounted(async () => {
	responsiveLayout();
	window.addEventListener('resize', responsiveLayout);
	window.addEventListener('beforeunload', beforeUnload);
	try {
		await document.fonts.load('16px "PDF Noto Sans"');
	} catch {
		error.value = '中文预览字体加载失败，请刷新页面。';
	}
});
onUnmounted(() => {
	window.removeEventListener('beforeunload', beforeUnload);
	window.removeEventListener('resize', responsiveLayout);
});
</script>

<template>
	<div class="editor" @dragover="dragOver" @drop="drop">
		<input
			ref="fileInput"
			type="file"
			accept=".pdf,application/pdf"
			hidden
			@change="fileChange"
		/>
		<input
			ref="imageInput"
			type="file"
			accept="image/png,image/jpeg,image/webp"
			hidden
			@change="uploadImage"
		/>
		<header class="header">
			<div class="brand">
				<FileText :size="22" />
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
			<nav v-if="pdf" class="header-navigation" aria-label="页面导航">
				<span v-if="fields.length" class="component-count">{{ fields.length }} 个组件</span>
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
			<button class="button" :disabled="!pdf || busy" @click="exportFile(true)">
				<Eye :size="16" />
				预览
			</button>
			<button class="button primary" :disabled="!pdf || busy" @click="exportFile()">
				<Download :size="16" />
				导出 PDF
			</button>
		</header>

		<div v-if="error || previewError" class="message error" role="alert">
			<span>{{ error || previewError }}</span>
			<button
				aria-label="关闭错误提示"
				@click="
					error = '';
					previewError = '';
				"
			>
				<X :size="16" />
			</button>
		</div>
		<div v-if="notice" class="message notice" role="status">{{ notice }}</div>
		<div v-if="!pdf" class="empty">
			<FileText :size="48" />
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
				'show-pages': mobilePanel === 'pages',
				'show-tools': mobilePanel === 'tools'
			}"
		>
			<button
				v-if="mobilePanel"
				class="mobile-panel-mask"
				aria-label="关闭面板"
				@click="mobilePanel = ''"
			/>
			<PageThumbnails :key="documentId" :pdf="pdf" :current="page" @navigate="navigate" />
			<DocumentViewport
				:key="documentId"
				ref="viewport"
				:source="pdf"
				:pdf="displayPdf!"
				:zoom="zoom"
				:keep-page="selected ? selectedPage : undefined"
				:mode="mode"
				:selected="selected?.id ?? ''"
				:selected-page="selectedPage"
				:fields="fields"
				:selected-field="selectedFieldId"
				:placement-kind="placementKind"
				:busy="busy"
				:inspect="inspect"
				@current="page = $event"
				@select="select"
				@field-select="selectField"
				@update="updateField"
				@remove="removeField"
				@configure="configure"
				@duplicate="duplicateField"
				@create="createField"
				@error="error = $event"
			/>
			<aside class="properties-dock">
				<div class="mobile-panel-heading">
					<strong>编辑工具</strong>
					<button class="icon-button" aria-label="关闭工具" @click="mobilePanel = ''">
						<X :size="20" />
					</button>
				</div>
				<nav class="dock-tools" aria-label="编辑工具">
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
						@click="setMode('edit')"
					>
						<TextCursorInput :size="17" />
						编辑原文
					</button>
					<div v-if="mode === 'add'" class="top-palette">
						<button
							v-for="item in palette"
							:key="item.kind"
							class="button palette-tool"
							:draggable="!!pdf && !busy"
							:disabled="!pdf || busy"
							:title="'拖到 PDF 页面上添加，' + item.hint"
							@dragstart="startPaletteDrag($event, item.kind)"
							@click="choosePlacement(item.kind)"
						>
							<component :is="item.icon" :size="16" />
							{{ placementLabels[item.kind] }}
						</button>
					</div>
				</nav>
				<section
					v-if="mode === 'add' && selectedField"
					class="top-properties"
					aria-label="组件属性"
				>
					<strong>
						{{ placementLabels[selectedField.kind] }} · 第 {{ selectedField.page }} 页
					</strong>
					<template v-if="selectedField.kind === 'text'">
						<label for="field-content">内容</label>
						<textarea
							id="field-content"
							v-model="selectedField.text"
							rows="1"
							:disabled="busy"
						/>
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
								selectedField.size = Math.max(
									6,
									Math.min(144, Number(selectedField.size) || 16)
								)
							"
						/>
						<label for="field-color">颜色</label>
						<input
							id="field-color"
							v-model="selectedField.color"
							type="color"
							:disabled="busy"
						/>
					</template>
					<button
						v-else
						class="button"
						:disabled="busy"
						@click="configure(selectedField)"
					>
						{{ selectedField.kind === 'stamp' ? '上传 / 更换签章' : '重新手写签名' }}
					</button>
					<span class="field-dimensions">
						{{ Math.round(selectedField.width) }} ×
						{{ Math.round(selectedField.height) }}
					</span>
				</section>
				<section
					v-if="mode === 'edit' && selected"
					class="top-properties"
					aria-label="原文属性"
				>
					<strong>第 {{ selectedPage }} 页原文</strong>
					<label for="content">内容</label>
					<textarea
						id="content"
						ref="contentInput"
						v-model="text"
						rows="1"
						:disabled="busy"
						@keydown.ctrl.enter.prevent="save"
					/>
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
					<button
						class="button primary"
						:disabled="
							busy || !dirty || !Number.isFinite(size) || size < 6 || size > 144
						"
						@click="save"
					>
						应用修改
					</button>
					<button class="button" :disabled="busy" @click="reset">取消</button>
					<span v-if="previewBusy" class="preview-state" role="status">预览更新中…</span>
				</section>
			</aside>
		</div>
		<div v-if="pdf" class="mobile-action-bar">
			<template v-if="placementKind">
				<span role="status">点击 PDF 放置{{ placementLabels[placementKind] }}</span>
				<button class="button" @click="placementKind = undefined">取消</button>
			</template>
			<template v-else>
				<button class="button" :disabled="busy" @click="fileInput?.click()">文件</button>
				<button
					class="button"
					@click="mobilePanel = mobilePanel === 'pages' ? '' : 'pages'"
				>
					页面 {{ page }}
				</button>
				<button
					class="button"
					@click="mobilePanel = mobilePanel === 'tools' ? '' : 'tools'"
				>
					工具
				</button>
				<button class="button" @click="fitPage">适合页宽</button>
				<details v-if="selectedField && mode === 'add'" class="mobile-field-menu">
					<summary>组件操作</summary>
					<div>
						<button class="button" @click="showFieldProperties">编辑</button>
						<button class="button" :disabled="busy" @click="duplicateField()">
							复制
						</button>
						<button
							class="button"
							:disabled="busy"
							@click="removeField(selectedFieldId)"
						>
							删除
						</button>
					</div>
				</details>
			</template>
		</div>
		<SignatureDialog v-if="signatureId" @save="saveSignature" @close="signatureId = ''" />
		<div
			v-if="outputPreviewUrl"
			class="output-preview-backdrop"
			@keydown.esc="closeOutputPreview"
		>
			<section
				class="output-preview-dialog"
				role="dialog"
				aria-modal="true"
				aria-labelledby="output-preview-title"
			>
				<header>
					<strong id="output-preview-title">PDF 导出效果预览</strong>
					<button class="button" @click="closeOutputPreview">
						<X :size="16" />
						关闭预览
					</button>
				</header>
				<iframe :src="outputPreviewUrl" title="PDF 导出效果预览" />
			</section>
		</div>
		<div v-if="busy" class="busy-indicator" role="status">正在处理 PDF…</div>
		<div v-if="dragging" class="drop-zone" @dragleave.self="dragging = false">
			<div>
				松开以打开 PDF
				<button class="button" @click="dragging = false">取消</button>
			</div>
		</div>
	</div>
</template>
