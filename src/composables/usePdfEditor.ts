import { onUnmounted, shallowRef } from 'vue';
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import ContentWorker from './pdfContent.worker?worker';
import type { TextChange, TextRegion } from './pdfContent';
import type { ExportPlacement } from './placements';

GlobalWorkerOptions.workerSrc = workerUrl;
const assets = import.meta.glob(
	'/node_modules/pdfjs-dist/{cmaps,standard_fonts,wasm}/*.{bcmap,pfb,ttf,wasm,mjs}',
	{ query: '?url', import: 'default', eager: true }
) as Record<string, string>;
const directories = { cMapUrl: 'cmaps', standardFontDataUrl: 'standard_fonts', wasmUrl: 'wasm' };
class BinaryDataFactory {
	async fetch({ kind, filename }: { kind: keyof typeof directories; filename: string }) {
		const url = assets[`/node_modules/pdfjs-dist/${directories[kind]}/${filename}`];
		if (!url) throw new Error(`缺少资源 ${filename}`);
		const response = await fetch(url);
		if (!response.ok) throw new Error(`无法读取资源 ${filename}`);
		return new Uint8Array(await response.arrayBuffer());
	}
}

export function usePdfEditor() {
	const pdf = shallowRef<PDFDocumentProxy>();
	const bytes = shallowRef<Uint8Array>();
	const name = shallowRef('');
	const page = shallowRef(1);
	const busy = shallowRef(false);
	const error = shallowRef('');
	const notice = shallowRef('');
	const revisions = shallowRef<Uint8Array[]>([]);
	const previewPdf = shallowRef<PDFDocumentProxy>();
	const previewBusy = shallowRef(false);
	const previewError = shallowRef('');
	const outputPreviewUrl = shallowRef('');
	function closeOutputPreview() {
		if (outputPreviewUrl.value) URL.revokeObjectURL(outputPreviewUrl.value);
		outputPreviewUrl.value = '';
	}
	let regionCache = new Map<number, Promise<TextRegion[]>>();
	let previewGeneration = 0;
	let disposed = false;
	function invalidatePreview() {
		previewGeneration++;
	}

	function clearPreview() {
		invalidatePreview();
		const old = previewPdf.value;
		previewPdf.value = undefined;
		previewBusy.value = false;
		previewError.value = '';
		void old?.loadingTask.destroy().catch(console.warn);
	}
	const worker = new ContentWorker();
	let sequence = 0;
	const requests = new Map<
		number,
		{ resolve: (result: unknown) => void; reject: (cause: Error) => void }
	>();
	worker.onmessage = event => {
		const request = requests.get(event.data.id);
		if (!request) return;
		requests.delete(event.data.id);
		if (event.data.error) request.reject(new Error(event.data.error));
		else request.resolve(event.data.result);
	};
	worker.onerror = () => {
		for (const request of requests.values())
			request.reject(new Error('PDF 编辑引擎加载失败，请刷新页面。'));
		requests.clear();
	};
	function request<T>(
		type: string,
		data: Uint8Array,
		pageIndex: number,
		change?: TextChange,
		fields?: ExportPlacement[]
	): Promise<T> {
		return new Promise((resolve, reject) => {
			const id = ++sequence;
			requests.set(id, { resolve: result => resolve(result as T), reject });
			worker.postMessage({
				id,
				type,
				data,
				page: pageIndex,
				change,
				fields,
				fontUrl: new URL(
					import.meta.env.BASE_URL + 'fonts/NotoSansCJKsc-Regular.otf',
					location.origin
				).href
			});
		});
	}

	async function prepare(data: Uint8Array, pageNumber: number) {
		const task = getDocument({ data: data.slice(), BinaryDataFactory, useWorkerFetch: false });
		try {
			const document = await task.promise;
			await document.getPage(pageNumber);
			const text = await request<TextRegion[]>('inspect', data, pageNumber - 1);
			return { document, text };
		} catch (cause) {
			await task.destroy();
			throw cause;
		}
	}

	async function preview(change: TextChange, pageNumber = page.value) {
		if (!bytes.value || disposed) return;
		const generation = ++previewGeneration;
		const source = bytes.value;
		const number = pageNumber;
		previewBusy.value = true;
		previewError.value = '';
		let task: ReturnType<typeof getDocument> | undefined;
		try {
			const result = await request<{ data: Uint8Array }>(
				'change',
				source,
				number - 1,
				change
			);
			if (generation !== previewGeneration || disposed) return;
			task = getDocument({
				data: result.data.slice(),
				BinaryDataFactory,
				useWorkerFetch: false
			});
			const next = await task.promise;
			await next.getPage(number);
			if (generation !== previewGeneration || disposed) {
				await task.destroy();
				return;
			}
			const old = previewPdf.value;
			previewPdf.value = next;
			void old?.loadingTask.destroy().catch(console.warn);
		} catch (cause) {
			void task?.destroy().catch(console.warn);
			if (generation === previewGeneration && !disposed)
				previewError.value = cause instanceof Error ? cause.message : String(cause);
		} finally {
			if (generation === previewGeneration && !disposed) previewBusy.value = false;
		}
	}

	async function activate(data: Uint8Array, pageNumber: number) {
		const next = await prepare(data, pageNumber);
		const old = pdf.value;
		bytes.value = data;
		pdf.value = next.document;
		regionCache = new Map([[pageNumber, Promise.resolve(next.text)]]);
		page.value = pageNumber;
		void old?.loadingTask.destroy().catch(console.warn);
	}

	async function run(operation: () => Promise<void>) {
		if (busy.value) return false;
		busy.value = true;
		error.value = '';
		try {
			await operation();
			return true;
		} catch (cause) {
			error.value = cause instanceof Error ? cause.message : String(cause);
			return false;
		} finally {
			busy.value = false;
		}
	}

	async function open(file: File) {
		return run(async () => {
			await activate(new Uint8Array(await file.arrayBuffer()), 1);
			name.value = file.name;
			revisions.value = [];
			notice.value = '';
		});
	}

	function inspect(number: number): Promise<TextRegion[]> {
		if (!bytes.value) return Promise.resolve([]);
		let result = regionCache.get(number);
		if (!result) {
			result = request<TextRegion[]>('inspect', bytes.value, number - 1);
			regionCache.set(number, result);
			const cache = regionCache;
			void result.catch(() => {
				if (cache.get(number) === result) cache.delete(number);
			});
		}
		return result;
	}

	async function apply(change: TextChange, pageNumber = page.value) {
		if (!bytes.value) return false;
		return run(async () => {
			const previous = bytes.value!;
			const result = await request<{ data: Uint8Array; usedFallback: boolean }>(
				'change',
				previous,
				pageNumber - 1,
				change
			);
			await activate(result.data, pageNumber);
			revisions.value = [...revisions.value, previous];
			notice.value = result.usedFallback
				? '原字体缺少部分字符，已使用 Noto Sans 中文字体。'
				: '文字已写入 PDF。';
		});
	}

	async function undo() {
		const previous = revisions.value.at(-1);
		if (!previous) return;
		await run(async () => {
			await activate(previous, page.value);
			revisions.value = revisions.value.slice(0, -1);
			notice.value = '已撤销上一次修改。';
		});
	}

	async function download(fields: ExportPlacement[] = [], previewOnly = false) {
		if (!bytes.value) return;
		await run(async () => {
			const data = fields.length
				? await request<Uint8Array>(
						'placements',
						bytes.value!,
						page.value - 1,
						undefined,
						fields
					)
				: bytes.value!;
			const url = URL.createObjectURL(
				new Blob([data.slice() as Uint8Array<ArrayBuffer>], { type: 'application/pdf' })
			);
			if (previewOnly) {
				closeOutputPreview();
				outputPreviewUrl.value = url;
				return;
			}
			const anchor = document.createElement('a');
			anchor.href = url;
			anchor.download = name.value.replace(/\.pdf$/i, '') + '_已编辑.pdf';
			anchor.click();
			setTimeout(() => URL.revokeObjectURL(url), 10000);
		});
	}
	onUnmounted(() => {
		disposed = true;
		closeOutputPreview();
		clearPreview();
		worker.terminate();
		for (const request of requests.values()) request.reject(new Error('编辑器已关闭。'));
		requests.clear();
		void pdf.value?.loadingTask.destroy();
	});
	return {
		pdf,
		previewPdf,
		previewBusy,
		previewError,
		preview,
		clearPreview,
		invalidatePreview,
		inspect,
		outputPreviewUrl,
		closeOutputPreview,
		bytes,
		name,
		page,
		busy,
		error,
		notice,
		revisions,
		open,
		apply,
		undo,
		download
	};
}
