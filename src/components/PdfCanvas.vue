<script setup lang="ts">
import { onUnmounted, shallowRef, useTemplateRef, watch } from 'vue';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { TextRegion } from '../composables/pdfContent';

const props = defineProps<{
	pdf: PDFDocumentProxy;
	page: number;
	zoom: number;
	mode: 'edit' | 'add';
	regions: TextRegion[];
	selected: string;
	busy: boolean;
}>();
const emit = defineEmits<{
	select: [region: TextRegion];
	place: [position: { x: number; y: number }];
	error: [message: string];
	size: [width: number, height: number];
}>();
const canvas = useTemplateRef<HTMLCanvasElement>('canvas');
const sheet = useTemplateRef<HTMLDivElement>('sheet');
const width = shallowRef(595);
const height = shallowRef(842);
const rendering = shallowRef(false);
let generation = 0;
let disposed = false;
let renderedPage: PDFPageProxy | undefined;
let renderTask: ReturnType<Awaited<ReturnType<PDFDocumentProxy['getPage']>>['render']> | undefined;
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
	{ immediate: true, flush: 'post' }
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
	>
		<canvas ref="canvas" class="pdf-image" />
		<template v-if="mode === 'edit' && !busy && !rendering">
			<button
				v-for="region in regions"
				:key="region.id"
				class="original-text-target"
				:class="{ selected: selected === region.id, unsupported: !region.editable }"
				:disabled="!region.editable"
				:aria-label="`编辑文字：${region.text}`"
				:title="region.editable ? region.text : '此处为旋转或竖排文字，暂不支持编辑'"
				:style="{
					left: region.bounds[0] * zoom + 'px',
					top: region.bounds[1] * zoom + 'px',
					width: Math.max(8, region.bounds[2] - region.bounds[0]) * zoom + 'px',
					height: Math.max(8, region.bounds[3] - region.bounds[1]) * zoom + 'px'
				}"
				@click="emit('select', region)"
			/>
		</template>
		<slot :page-width="width" :page-height="height" :rendering="rendering" />
		<div v-if="rendering" class="page-loading">正在渲染页面…</div>
	</div>
</template>
