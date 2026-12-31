import { onUnmounted, shallowRef } from 'vue';
import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import ContentWorker from './pdfContent.worker?worker';
import type { TextChange, TextRegion } from './pdfContent';
import type { ExportPlacement } from './placements';
import { fontBaseUrl, needsVisualMatch } from './fonts';
import {
  findCoreCjkLocalCandidates,
  findMatchingLocalFont,
  initLocalFonts,
  requestSystemFonts,
  supportsSystemFontAccess,
  systemFontAuthorized,
} from './localFonts';
import { showError, showInfo, showSuccess } from './toast';

GlobalWorkerOptions.workerSrc = workerUrl;
const assets = import.meta.glob(
  '/node_modules/pdfjs-dist/{cmaps,standard_fonts,wasm}/*.{bcmap,pfb,ttf,wasm,mjs}',
  { query: '?url', import: 'default', eager: true },
) as Record<string, string>;
const directories = { cMapUrl: 'cmaps', standardFontDataUrl: 'standard_fonts', wasmUrl: 'wasm' };
function pdfErrorMessage(cause: unknown) {
  const message = cause instanceof Error ? cause.message : String(cause);
  const name = typeof cause === 'object' && cause !== null && 'name' in cause ? cause.name : '';
  if (
    name === 'PasswordException' ||
    /no password given|password required|incorrect password/i.test(message)
  ) {
    return '此 PDF 已加密，需要密码才能打开。当前暂不支持打开加密 PDF，请选择未加密的文件。';
  }
  return message;
}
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
  const revisions = shallowRef<Uint8Array[]>([]);
  const redoStack = shallowRef<Uint8Array[]>([]);
  void initLocalFonts();
  const outputPreviewUrl = shallowRef('');
  const outputPreviewPdf = shallowRef<PDFDocumentProxy>();
  function closeOutputPreview() {
    if (outputPreviewUrl.value) URL.revokeObjectURL(outputPreviewUrl.value);
    outputPreviewUrl.value = '';
    const previewDoc = outputPreviewPdf.value;
    outputPreviewPdf.value = undefined;
    if (previewDoc) void previewDoc.loadingTask.destroy().catch(console.warn);
  }
  let regionCache = new Map<number, Promise<TextRegion[]>>();
  let disposed = false;
  let worker: Worker | undefined;
  let sequence = 0;
  const requests = new Map<
    number,
    { resolve: (result: unknown) => void; reject: (cause: Error) => void }
  >();
  function handleWorkerMessage(event: MessageEvent) {
    const request = requests.get(event.data.id);
    if (!request) return;
    requests.delete(event.data.id);
    if (event.data.error) request.reject(new Error(event.data.error));
    else request.resolve(event.data.result);
  }

  function failWorker(cause: unknown) {
    const detail =
      cause instanceof ErrorEvent
        ? `${cause.message || 'Worker 脚本加载失败'}${cause.filename ? ` (${cause.filename}:${cause.lineno})` : ''}`
        : cause instanceof Error
          ? cause.message
          : String(cause);
    console.error('PDF 编辑引擎错误：', cause);
    const failure = new Error(`PDF 编辑引擎加载失败：${detail}。请重试。`);
    for (const request of requests.values()) request.reject(failure);
    requests.clear();
    worker?.terminate();
    worker = undefined;
    return failure;
  }

  function request<T>(
    type: string,
    data: Uint8Array,
    pageIndex: number,
    change?: TextChange,
    fields?: ExportPlacement[],
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      if (!worker) {
        try {
          worker = new ContentWorker();
          worker.onmessage = handleWorkerMessage;
          worker.onerror = failWorker;
          worker.onmessageerror = () => failWorker(new Error('Worker 消息无法解析'));
        } catch (cause) {
          reject(failWorker(cause));
          return;
        }
      }
      const id = ++sequence;
      const timeout = window.setTimeout(() => {
        failWorker(new Error('等待编辑引擎响应超时（60 秒）'));
      }, 60000);
      requests.set(id, {
        resolve: (result) => {
          clearTimeout(timeout);
          resolve(result as T);
        },

        reject: (cause) => {
          clearTimeout(timeout);
          reject(cause);
        },
      });
      try {
        worker.postMessage({
          id,
          type,
          data,
          page: pageIndex,
          change,
          fields,
          fontBaseUrl: fontBaseUrl(),
        });
      } catch (cause) {
        failWorker(cause);
      }
    });
  }

  async function prepare(data: Uint8Array, pageNumber: number) {
    const task = getDocument({ data: data.slice(), BinaryDataFactory, useWorkerFetch: false });
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        (async () => {
          const document = await task.promise;
          await document.getPage(pageNumber);
          return { document };
        })(),
        new Promise<never>((_resolve, reject) => {
          timeout = setTimeout(
            () =>
              reject(
                new Error(
                  'PDF 加载超时，请重试；若 UC 浏览器持续无法打开，请更新浏览器或使用 Chrome。',
                ),
              ),
            60000,
          );
        }),
      ]);
    } catch (cause) {
      void task.destroy().catch(console.warn);
      throw cause;
    } finally {
      clearTimeout(timeout);
    }
  }

  async function attachLocalFont(change: TextChange, pageNumber: number): Promise<TextChange> {
    if ((change.fontId && change.fontId !== 'auto') || change.regionId === undefined) {
      return change;
    }
    try {
      const regions = await inspect(pageNumber);
      const original = regions.find((item) => item.id === change.regionId);
      if (!original || !original.font) return change;
      const strokeSyntheticBold =
        original.strokeWidth !== undefined && !original.strokeOnly && original.nativeWeight < 600;
      const targetStyle = strokeSyntheticBold
        ? {
            weight: original.nativeWeight,
            bold: original.nativeWeight >= 600,
            italic: change.italic ?? original.italic,
          }
        : {
            weight: change.weight === undefined ? original.weight : change.weight,
            bold: change.bold ?? original.bold,
            italic: change.italic ?? original.italic,
          };
      const hasNewChars = [...change.text].some((ch) => ch !== '\n' && !original.text.includes(ch));
      if (!hasNewChars) return change;
      if (supportsSystemFontAccess && !systemFontAuthorized.value) {
        await requestSystemFonts();
      }
      const customFont = await findMatchingLocalFont(original.font, targetStyle);
      if (customFont) return { ...change, customFont };
      if (needsVisualMatch(original.font, original.text)) {
        const candidateLocalFonts = await findCoreCjkLocalCandidates();
        return candidateLocalFonts.length ? { ...change, candidateLocalFonts } : change;
      }
      return change;
    } catch {
      return change;
    }
  }

  type EditResult = {
    data: Uint8Array;
    usedFallback: boolean;
    usedLocalFont?: boolean;
    fontLabel: string;
  };

  async function activate(data: Uint8Array, pageNumber: number) {
    const next = await prepare(data, pageNumber);
    const old = pdf.value;
    bytes.value = data;
    pdf.value = next.document;
    regionCache = new Map();
    page.value = pageNumber;
    void old?.loadingTask.destroy().catch(console.warn);
  }

  async function run(operation: () => Promise<void>) {
    if (busy.value) return false;
    busy.value = true;
    try {
      await operation();
      return true;
    } catch (cause) {
      showError(pdfErrorMessage(cause));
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
      redoStack.value = [];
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
      const enriched = await attachLocalFont(change, pageNumber);
      const result = await request<EditResult>('change', previous, pageNumber - 1, enriched);
      await activate(result.data, pageNumber);
      revisions.value = [...revisions.value, previous];
      redoStack.value = [];
      if (result.usedLocalFont) {
        showSuccess(`已保留原文字形并匹配本地「${result.fontLabel}」补全新增字符。`);
      } else if (result.usedFallback) {
        showInfo(`原字体缺少新增字符，已自动匹配「${result.fontLabel}」并校准字面大小。`);
      } else {
        showSuccess('文字已写入 PDF。');
      }
    });
  }

  async function undo() {
    const previous = revisions.value.at(-1);
    if (!previous || !bytes.value) return;
    const current = bytes.value;
    await run(async () => {
      await activate(previous, page.value);
      revisions.value = revisions.value.slice(0, -1);
      redoStack.value = [...redoStack.value, current];
      showSuccess('已撤销上一次修改。');
    });
  }

  async function redo() {
    const next = redoStack.value.at(-1);
    if (!next || !bytes.value) return;
    const current = bytes.value;
    await run(async () => {
      await activate(next, page.value);
      redoStack.value = redoStack.value.slice(0, -1);
      revisions.value = [...revisions.value, current];
      showSuccess('已重做修改。');
    });
  }

  async function download(
    fields: ExportPlacement[] = [],
    previewOnly = false,
    withDocument = false,
  ) {
    if (!bytes.value) return;
    await run(async () => {
      const data = fields.length
        ? await request<Uint8Array>('placements', bytes.value!, page.value - 1, undefined, fields)
        : bytes.value!;
      const url = URL.createObjectURL(
        new Blob([data.slice() as Uint8Array<ArrayBuffer>], { type: 'application/pdf' }),
      );
      if (previewOnly) {
        closeOutputPreview();
        if (withDocument) {
          const prepared = await prepare(data, 1);
          if (disposed) {
            URL.revokeObjectURL(url);
            void prepared.document.loadingTask.destroy().catch(console.warn);
            return;
          }
          outputPreviewPdf.value = prepared.document;
        }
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
    worker?.terminate();
    for (const request of requests.values()) request.reject(new Error('编辑器已关闭。'));
    requests.clear();
    void pdf.value?.loadingTask.destroy();
  });
  return {
    pdf,
    inspect,
    outputPreviewUrl,
    outputPreviewPdf,
    closeOutputPreview,
    bytes,
    name,
    page,
    busy,
    revisions,
    redoStack,
    open,
    apply,
    undo,
    redo,
    download,
  };
}
