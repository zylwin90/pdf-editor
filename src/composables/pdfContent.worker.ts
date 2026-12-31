import type { TextChange } from './pdfContent';
import type { ExportPlacement } from './placements';
import {
  defaultFontId,
  fontAppearance,
  fontDefinition,
  resolveFontId,
  type FontAssets,
} from './fonts';

// Register the message handler before loading MuPDF's asynchronous WASM module.
// A static import delays registration and can lose the very first request.
let engine: Promise<typeof import('./pdfContent')> | undefined;
const fontCache = new Map<string, Promise<Uint8Array>>();
const loadedFonts: FontAssets = {};
function loadFont(id: string, baseUrl: string) {
  let result = fontCache.get(id);
  if (!result) {
    result = (async () => {
      const response = await fetch(new URL(fontDefinition(id).file, baseUrl));
      if (!response.ok) throw new Error(`字体「${fontDefinition(id).label}」加载失败，请重试。`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      loadedFonts[id] = bytes;
      return bytes;
    })();
    fontCache.set(id, result);
    void result.catch(() => fontCache.delete(id));
  }
  return result;
}
self.onmessage = async (
  event: MessageEvent<{
    id: number;
    type: string;
    data: Uint8Array;
    page: number;
    change?: TextChange;
    fields?: ExportPlacement[];
    fontBaseUrl: string;
  }>,
) => {
  const { id, type, data, page, change, fontBaseUrl } = event.data;
  try {
    const { changeText, inspectPage, RequiredFonts, writePlacements } = await (engine ??= import(
      './pdfContent'
    ).catch((cause) => {
      engine = undefined;
      throw new Error(
        `PDF 编辑引擎初始化失败：${cause instanceof Error ? cause.message : String(cause)}`,
      );
    }));
    if (type === 'inspect') {
      self.postMessage({ id, result: inspectPage(data, page) });
    } else {
      const ids = new Set<string>();
      if (type === 'placements') {
        ids.add(defaultFontId);
        for (const field of event.data.fields ?? [])
          if (field.kind === 'text' && field.text) {
            const appearance = fontAppearance(field.fontId, field);
            ids.add(resolveFontId(field.fontId, undefined, field));
            ids.add(resolveFontId(defaultFontId, undefined, appearance));
          }
      } else {
        // Most edits need no external font files, even for an unknown face.
        try {
          self.postMessage({ id, result: changeText(data, page, change!, loadedFonts) });
          return;
        } catch (error) {
          if (!(error instanceof RequiredFonts)) throw error;
          for (const fontId of error.ids) ids.add(fontId);
        }
      }
      const fontAssets: FontAssets = Object.fromEntries(
        await Promise.all(
          [...ids].map(async (fontId) => [fontId, await loadFont(fontId, fontBaseUrl)]),
        ),
      );
      self.postMessage({
        id,
        result:
          type === 'placements'
            ? writePlacements(data, event.data.fields!, fontAssets)
            : changeText(data, page, change!, loadedFonts),
      });
    }
  } catch (cause) {
    console.error('PDF Worker 执行失败：', cause);
    self.postMessage({ id, error: cause instanceof Error ? cause.message : String(cause) });
  }
};
