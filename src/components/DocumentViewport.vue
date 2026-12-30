<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, shallowRef, useTemplateRef, watch } from 'vue';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import DocumentPage from './DocumentPage.vue';
import type { TextRegion } from '../composables/pdfContent';
import {
	movePlacementToPage,
	textLayout,
	placementLabels,
	type Placement
} from '../composables/placements';
defineOptions({ inheritAttrs: false });
const props = defineProps<{
	source: PDFDocumentProxy;
	pdf: PDFDocumentProxy;
	zoom: number;
	keepPage?: number;
	mode: 'edit' | 'add';
	selected: string;
	selectedPage: number;
	fields: Placement[];
	selectedField: string;
	busy: boolean;
	inspect: (page: number) => Promise<TextRegion[]>;
}>();
const emit = defineEmits<{
	current: [page: number];
	error: [message: string];
	update: [field: Placement];
}>();
const scroller = useTemplateRef<HTMLDivElement>('scroller');
const current = shallowRef(1);
const sizes = shallowRef<Record<number, { width: number; height: number }>>({});
const defaultSize = shallowRef({ width: 595, height: 842 });
const pages = computed(() =>
	Array.from({ length: props.source.numPages }, (_, index) => index + 1)
);
const mounted = computed(() => {
	const first = Math.max(1, Math.min(current.value - 1, props.source.numPages - 2));
	const result = new Set(
		[first, first + 1, first + 2].filter(number => number <= props.source.numPages)
	);
	if (props.keepPage) result.add(props.keepPage);
	return result;
});
const elements = new Map<number, HTMLElement>();
let frame = 0;
interface DragState {
	field: Placement;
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

function startDrag(field: Placement, event: PointerEvent) {
	if (props.busy || props.mode !== 'add') return;
	cancelDrag();
	const pageElement = elements.get(field.page);
	if (!pageElement) return;
	const rect = pageElement.getBoundingClientRect();
	dragState.value = {
		field: { ...field },
		pointerId: event.pointerId,
		startX: event.clientX,
		startY: event.clientY,
		x: event.clientX,
		y: event.clientY,
		grabX: (event.clientX - rect.left) / props.zoom - field.x,
		grabY: (event.clientY - rect.top) / props.zoom - field.y,
		moved: false,
		fontSize: field.kind === 'text' ? textLayout(field).size : field.size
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
	event.preventDefault();
	dragState.value = {
		...state,
		x: event.clientX,
		y: event.clientY,
		moved:
			state.moved ||
			Math.hypot(event.clientX - state.startX, event.clientY - state.startY) >= 3
	};
}

function autoScroll() {
	const state = dragState.value;
	const container = scroller.value;
	if (!state || !container) return;
	if (state.moved) {
		const bounds = container.getBoundingClientRect();
		if (state.x >= bounds.left && state.x <= bounds.right) {
			const edge = Math.min(70, bounds.height / 4);
			const speed =
				state.y < bounds.top + edge
					? -Math.min(20, ((bounds.top + edge - state.y) / edge) * 20)
					: state.y > bounds.bottom - edge
						? Math.min(20, ((state.y - bounds.bottom + edge) / edge) * 20)
						: 0;
			container.scrollTop += speed;
		}
	}
	dragFrame = requestAnimationFrame(autoScroll);
}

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
	let targetPage = state.field.page;
	let closest = Infinity;
	for (const [number, element] of elements) {
		const rect = element.getBoundingClientRect();
		const dx = Math.max(rect.left - event.clientX, 0, event.clientX - rect.right);
		const dy = Math.max(rect.top - event.clientY, 0, event.clientY - rect.bottom);
		const distance = dx * dx + dy * dy;
		if (distance < closest) {
			closest = distance;
			targetPage = number;
		}
	}
	try {
		const source = props.source;
		const page = await source.getPage(targetPage);
		if (token !== dragGeneration || source !== props.source || props.busy) return;
		const viewport = page.getViewport({ scale: 1 });
		recordSize(targetPage, viewport.width, viewport.height);
		await nextTick();
		if (token !== dragGeneration) return;
		const rect = elements.get(targetPage)!.getBoundingClientRect();
		emit(
			'update',
			movePlacementToPage(
				state.field,
				{
					page: targetPage,
					left: rect.left,
					top: rect.top,
					width: viewport.width,
					height: viewport.height
				},
				{ x: event.clientX, y: event.clientY },
				{ x: state.grabX, y: state.grabY },
				props.zoom
			)
		);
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
				target < rect.top
					? rect.top - target
					: target > rect.bottom
						? target - rect.bottom
						: 0;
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
			if (!cancelled)
				emit('error', cause instanceof Error ? cause.message : '读取页面尺寸失败。');
		}
	},
	{ immediate: true }
);
watch(
	() => props.zoom,
	async () => {
		await nextTick();
		await scrollToPage(current.value);
	}
);
onMounted(trackScroll);
onUnmounted(() => {
	cancelAnimationFrame(frame);
	cancelDrag();
});
defineExpose({ scrollToPage });
</script>
<template>
	<div ref="scroller" class="document-scroll" @scroll.passive="trackScroll">
		<section
			v-for="number in pages"
			:key="number"
			:ref="element => setElement(number, element)"
			class="page-shell"
			:data-page="number"
			:style="{
				width: pageSize(number).width * zoom + 'px',
				height: pageSize(number).height * zoom + 'px'
			}"
		>
			<DocumentPage
				v-if="mounted.has(number)"
				v-bind="$attrs"
				:source="source"
				:pdf="pdf"
				:page="number"
				:zoom="zoom"
				:mode="mode"
				:selected="selected"
				:selected-page="selectedPage"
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
	<Teleport to="body">
		<div
			v-if="dragState?.moved"
			class="component-drag-preview"
			:style="{
				left: dragState.x - dragState.grabX * zoom + 'px',
				top: dragState.y - dragState.grabY * zoom + 'px',
				width: dragState.field.width + 'px',
				height: dragState.field.height + 'px',
				transform: `scale(${zoom})`
			}"
		>
			<div
				v-if="dragState.field.kind === 'text'"
				class="placed-text-display"
				:style="{
					fontSize: dragState.fontSize + 'px',
					lineHeight: dragState.fontSize * 1.4 + 'px',
					color: dragState.field.color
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
