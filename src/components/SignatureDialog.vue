<script setup lang="ts">
import { onMounted, shallowRef, useTemplateRef } from 'vue';
const emit = defineEmits<{ close: []; save: [image: string] }>();
const canvas = useTemplateRef<HTMLCanvasElement>('canvas');
const hasInk = shallowRef(false);
const color = shallowRef('#20262b');
let drawing = false;
function point(event: PointerEvent) {
	const rect = canvas.value!.getBoundingClientRect();
	return [
		((event.clientX - rect.left) * 1000) / rect.width,
		((event.clientY - rect.top) * 400) / rect.height
	];
}

function down(event: PointerEvent) {
	const target = canvas.value!;
	target.setPointerCapture(event.pointerId);
	const context = target.getContext('2d')!;
	const [x, y] = point(event);
	context.strokeStyle = color.value;
	context.fillStyle = color.value;
	context.lineWidth = 4;
	context.lineCap = 'round';
	context.lineJoin = 'round';
	context.beginPath();
	context.arc(x!, y!, 2, 0, Math.PI * 2);
	context.fill();
	context.beginPath();
	context.moveTo(x!, y!);
	drawing = true;
	hasInk.value = true;
}

function move(event: PointerEvent) {
	if (!drawing) return;
	const [x, y] = point(event);
	const context = canvas.value!.getContext('2d')!;
	context.lineTo(x!, y!);
	context.stroke();
}

function clear() {
	canvas.value!.getContext('2d')!.clearRect(0, 0, 1000, 400);
	hasInk.value = false;
}

function save() {
	if (!hasInk.value) return;
	const source = canvas.value!;
	const pixels = source.getContext('2d')!.getImageData(0, 0, 1000, 400).data;
	let left = 1000,
		top = 400,
		right = 0,
		bottom = 0;
	for (let y = 0; y < 400; y++) {
		for (let x = 0; x < 1000; x++) {
			if (pixels[(y * 1000 + x) * 4 + 3]) {
				left = Math.min(left, x);
				right = Math.max(right, x);
				top = Math.min(top, y);
				bottom = Math.max(bottom, y);
			}
		}
	}
	left = Math.max(0, left - 8);
	top = Math.max(0, top - 8);
	right = Math.min(999, right + 8);
	bottom = Math.min(399, bottom + 8);
	const result = document.createElement('canvas');
	result.width = right - left + 1;
	result.height = bottom - top + 1;
	result
		.getContext('2d')!
		.drawImage(
			source,
			left,
			top,
			result.width,
			result.height,
			0,
			0,
			result.width,
			result.height
		);
	emit('save', result.toDataURL('image/png'));
}
const closeButton = useTemplateRef<HTMLButtonElement>('closeButton');
onMounted(() => closeButton.value?.focus());
</script>
<template>
	<div class="signature-backdrop" @keydown.esc.stop="emit('close')">
		<section
			role="dialog"
			aria-modal="true"
			aria-labelledby="signature-title"
			class="signature-dialog"
		>
			<header>
				<h2 id="signature-title">手写签名</h2>
				<button ref="closeButton" class="button" @click="emit('close')">关闭</button>
			</header>
			<p>在下方书写，确认后放入选中的签名组件。</p>
			<canvas
				ref="canvas"
				width="1000"
				height="400"
				aria-label="手写签名区域"
				@pointerdown="down"
				@pointermove="move"
				@pointerup="drawing = false"
				@pointercancel="drawing = false"
				@lostpointercapture="drawing = false"
			/>
			<footer>
				<label>
					笔迹颜色
					<input v-model="color" type="color" />
				</label>
				<button class="button" @click="clear">清空重写</button>
				<button class="button primary" :disabled="!hasInk" @click="save">使用此签名</button>
			</footer>
		</section>
	</div>
</template>
