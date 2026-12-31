import { shallowRef } from 'vue';
import { isGenericPdfFontName, weightFromFontName } from './fonts';

export interface CustomFontPayload {
  id: string;
  label: string;
  bytes: Uint8Array;
  subfont?: number;
  weight: number;
  italic: boolean;
}

interface ParsedFaceMeta {
  subfont: number;
  names: string[];
  displayName: string;
  weight: number;
  italic: boolean;
}

interface LocalFontEntry {
  id: string;
  displayName: string;
  keys: Set<string>;
  weight: number;
  italic: boolean;
  subfont: number;
  source: 'system' | 'imported';
  loadBytes: () => Promise<Uint8Array>;
}

interface StoredFontRecord {
  id: string;
  fileName: string;
  bytes: Uint8Array;
  addedAt: number;
}

interface LocalFontData {
  family: string;
  fullName: string;
  postscriptName: string;
  style: string;
  blob: () => Promise<Blob>;
}

declare global {
  interface Window {
    queryLocalFonts?: () => Promise<LocalFontData[]>;
  }
}

const DB_NAME = 'pdf-editor-local-fonts';
const STORE_NAME = 'font-files';

// Canonical alias groups so PDF subset names like "XEKKFX+SimHei" or "宋体"
// match local Windows/macOS/Office/WPS fonts regardless of language or PostScript naming.
const ALIAS_GROUPS: string[][] = [
  ['simhei', '黑体', 'stheit', 'stheiti', 'heitisc', 'heiti'],
  ['simsun', '宋体', 'nsimsun', '新宋体', 'stsong', 'songtisc', 'songti'],
  ['microsoftyahei', 'msyh', '微软雅黑', 'microsoftyaheiui'],
  ['kaiti', '楷体', 'kaitigb2312', '楷体gb2312', 'stkaiti', 'kaitisc', 'simkai'],
  ['fangsong', '仿宋', 'fangsonggb2312', '仿宋gb2312', 'stfangsong', 'simfang'],
  ['dengxian', '等线'],
  ['pingfangsc', 'pingfang', '苹方', '苹方简'],
  ['fzxbsjw', 'fzxbs', 'fzxaiobiaosong', 'fzxiaoBiaosong', '方正小标宋', '方正小标宋简体'],
  ['fzshusong', 'fzssjw', '方正书宋', '方正书宋简体'],
  ['fzfangsong', 'fzfsjw', '方正仿宋', '方正仿宋简体'],
  ['fzkai', 'fzktjw', '方正楷体', '方正楷体简体'],
  ['fzhei', 'fzhtjw', '方正黑体', '方正黑体简体'],
  ['lishu', 'simli', '隶书', 'stlishu'],
  ['youyuan', 'simyou', '幼圆'],
  ['stxingkai', '华文行楷'],
  ['stxinwei', '华文新魏'],
  ['stzhongsong', '华文中宋'],
  ['arial', 'arialmt'],
  ['timesnewroman', 'timesnewromanps', 'timesnewromanpsmt'],
  ['calibri'],
  ['cambria'],
  ['couriernew', 'couriernewps', 'couriernewpsmt'],
  ['consolas'],
  ['tahoma'],
  ['verdana'],
  ['georgia'],
  ['segoeui'],
  ['trebuchetms'],
];

export function normalizeFontKey(raw: string): string {
  return raw
    .replace(/^[A-Z]{6}\+/, '')
    .toLowerCase()
    .replace(
      /[-_,\s]*(regular|bold|italic|oblique|bolditalic|boldoblique|medium|light|semibold|demibold|extrabold|black|heavy|thin|normal|psmt|mt|ps)$/g,
      '',
    )
    .replace(/[\s\-_.,()+/\\'"[\]]+/g, '');
}

const aliasLookup = new Map<string, string[]>();
for (const group of ALIAS_GROUPS) {
  const normalized = group.map(normalizeFontKey).filter(Boolean);
  for (const key of normalized) {
    aliasLookup.set(key, normalized);
  }
}

function expandKeys(names: string[]): Set<string> {
  const keys = new Set<string>();
  for (const name of names) {
    if (!name) continue;
    const exact = name
      .replace(/^[A-Z]{6}\+/, '')
      .toLowerCase()
      .replace(/[\s\-_.,()+/\\'"[\]]+/g, '');
    if (exact) keys.add(exact);
    const base = normalizeFontKey(name);
    if (base) {
      keys.add(base);
      const group = aliasLookup.get(base);
      if (group) for (const alias of group) keys.add(alias);
    }
  }
  return keys;
}

function decodeNameBytes(bytes: Uint8Array, platformID: number, encodingID: number): string {
  try {
    if (platformID === 0 || (platformID === 3 && (encodingID === 1 || encodingID === 10))) {
      return new TextDecoder('utf-16be').decode(bytes).replace(/\0/g, '').trim();
    }
    if (platformID === 3 && encodingID === 3) {
      return new TextDecoder('gb18030').decode(bytes).replace(/\0/g, '').trim();
    }
    if (platformID === 1 && encodingID === 25) {
      return new TextDecoder('gb18030').decode(bytes).replace(/\0/g, '').trim();
    }
    return new TextDecoder('latin1').decode(bytes).replace(/\0/g, '').trim();
  } catch {
    return '';
  }
}

function parseSingleSfnt(
  view: DataView,
  bytes: Uint8Array,
  offset: number,
  subfont: number,
): ParsedFaceMeta | null {
  if (offset + 12 > view.byteLength) return null;
  const numTables = view.getUint16(offset + 4, false);
  let nameOffset = 0;
  let nameLength = 0;
  let os2Offset = 0;
  let os2Length = 0;
  let headOffset = 0;

  for (let i = 0; i < numTables; i++) {
    const entry = offset + 12 + i * 16;
    if (entry + 16 > view.byteLength) break;
    const tag = String.fromCharCode(
      view.getUint8(entry),
      view.getUint8(entry + 1),
      view.getUint8(entry + 2),
      view.getUint8(entry + 3),
    );
    const tableOffset = view.getUint32(entry + 8, false);
    const tableLength = view.getUint32(entry + 12, false);
    if (tag === 'name') {
      nameOffset = tableOffset;
      nameLength = tableLength;
    } else if (tag === 'OS/2') {
      os2Offset = tableOffset;
      os2Length = tableLength;
    } else if (tag === 'head') {
      headOffset = tableOffset;
    }
  }

  let weight = 400;
  let italic = false;
  if (os2Offset && os2Offset + 64 <= view.byteLength && os2Length >= 64) {
    const w = view.getUint16(os2Offset + 4, false);
    if (w >= 100 && w <= 900) weight = w;
    const fsSelection = view.getUint16(os2Offset + 62, false);
    if (fsSelection & 0x01 || fsSelection & 0x200) italic = true;
  } else if (headOffset && headOffset + 46 <= view.byteLength) {
    const macStyle = view.getUint16(headOffset + 44, false);
    if (macStyle & 0x01) weight = 700;
    if (macStyle & 0x02) italic = true;
  }

  const families: string[] = [];
  const fullNames: string[] = [];
  const postscripts: string[] = [];
  const subfamilies: string[] = [];

  if (nameOffset && nameOffset + 6 <= view.byteLength && nameLength >= 6) {
    const count = view.getUint16(nameOffset + 2, false);
    const stringStorage = nameOffset + view.getUint16(nameOffset + 4, false);
    for (let i = 0; i < count; i++) {
      const rec = nameOffset + 6 + i * 12;
      if (rec + 12 > view.byteLength) break;
      const platformID = view.getUint16(rec, false);
      const encodingID = view.getUint16(rec + 2, false);
      const languageID = view.getUint16(rec + 4, false);
      const nameID = view.getUint16(rec + 6, false);
      const length = view.getUint16(rec + 8, false);
      const strOffset = stringStorage + view.getUint16(rec + 10, false);
      if (![1, 2, 4, 6, 16, 17].includes(nameID)) continue;
      if (strOffset + length > view.byteLength || length === 0) continue;
      const decoded = decodeNameBytes(
        bytes.subarray(strOffset, strOffset + length),
        platformID,
        encodingID,
      );
      if (!decoded) continue;
      const isChinese = languageID === 0x0804 || /[\u4e00-\u9fff]/.test(decoded);
      if (nameID === 1 || nameID === 16) {
        if (isChinese) families.unshift(decoded);
        else families.push(decoded);
      } else if (nameID === 2 || nameID === 17) {
        subfamilies.push(decoded);
      } else if (nameID === 4) {
        if (isChinese) fullNames.unshift(decoded);
        else fullNames.push(decoded);
      } else if (nameID === 6) {
        postscripts.push(decoded);
      }
    }
  }

  const names = [...new Set([...fullNames, ...families, ...postscripts])];
  if (!names.length) return null;
  for (const sub of subfamilies) {
    if (/bold|粗/i.test(sub) && weight < 600) weight = 700;
    if (/italic|oblique|斜/i.test(sub)) italic = true;
  }
  for (const n of names) {
    const w = weightFromFontName(n);
    if (w && w >= 600 && weight === 400) weight = w;
  }
  const displayName = fullNames[0] ?? families[0] ?? postscripts[0]!;
  return { subfont, names, displayName, weight, italic };
}

export function parseFontFaces(bytes: Uint8Array): ParsedFaceMeta[] {
  if (bytes.byteLength < 12) return [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = String.fromCharCode(
    view.getUint8(0),
    view.getUint8(1),
    view.getUint8(2),
    view.getUint8(3),
  );
  if (magic === 'ttcf') {
    if (bytes.byteLength < 16) return [];
    const numFonts = Math.min(64, view.getUint32(8, false));
    const faces: ParsedFaceMeta[] = [];
    for (let i = 0; i < numFonts; i++) {
      const dirPos = 12 + i * 4;
      if (dirPos + 4 > view.byteLength) break;
      const tableOffset = view.getUint32(dirPos, false);
      const parsed = parseSingleSfnt(view, bytes, tableOffset, i);
      if (parsed) faces.push(parsed);
    }
    return faces;
  }
  const single = parseSingleSfnt(view, bytes, 0, 0);
  return single ? [single] : [];
}

export const supportsSystemFontAccess =
  typeof window !== 'undefined' && typeof window.queryLocalFonts === 'function';
export const systemFontAuthorized = shallowRef(false);
export const localFontCount = shallowRef(0);
export const importedFontLabels = shallowRef<string[]>([]);
let systemFontPromptAttempted = false;

const entries = new Map<string, LocalFontEntry>();
const byteCache = new Map<string, Promise<Uint8Array>>();
let initialized = false;

function refreshStats() {
  localFontCount.value = entries.size;
  const imported = new Set<string>();
  for (const entry of entries.values()) {
    if (entry.source === 'imported') imported.add(entry.displayName);
  }
  importedFontLabels.value = [...imported];
}

function openDatabase(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function registerBufferRecord(record: StoredFontRecord) {
  const faces = parseFontFaces(record.bytes);
  if (!faces.length) {
    const fallbackName = record.fileName.replace(/\.(ttf|otf|ttc)$/i, '');
    const id = `imported:${record.id}:0`;
    entries.set(id, {
      id,
      displayName: fallbackName,
      keys: expandKeys([fallbackName]),
      weight: weightFromFontName(fallbackName) ?? 400,
      italic: /italic|oblique|斜/i.test(fallbackName),
      subfont: 0,
      source: 'imported',
      loadBytes: () => Promise.resolve(record.bytes),
    });
    return 1;
  }
  for (const face of faces) {
    const id = `imported:${record.id}:${face.subfont}`;
    entries.set(id, {
      id,
      displayName: face.displayName,
      keys: expandKeys(face.names),
      weight: face.weight,
      italic: face.italic,
      subfont: face.subfont,
      source: 'imported',
      loadBytes: () => Promise.resolve(record.bytes),
    });
  }
  return faces.length;
}

async function restoreImportedFonts() {
  const db = await openDatabase();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => {
        const records = (req.result ?? []) as StoredFontRecord[];
        for (const rec of records) {
          if (rec?.bytes) {
            registerBufferRecord({
              ...rec,
              bytes: rec.bytes instanceof Uint8Array ? rec.bytes : new Uint8Array(rec.bytes),
            });
          }
        }
        refreshStats();
        resolve();
      };
      req.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
  db.close();
}

export async function importFontFiles(files: FileList | File[]): Promise<number> {
  const list = Array.from(files);
  if (!list.length) return 0;
  const db = await openDatabase();
  let addedFaces = 0;
  for (const file of list) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const record: StoredFontRecord = {
      id: `${file.name}:${file.size}`,
      fileName: file.name,
      bytes,
      addedAt: Date.now(),
    };
    addedFaces += registerBufferRecord(record);
    if (db) {
      await new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(STORE_NAME, 'readwrite');
          tx.objectStore(STORE_NAME).put(record);
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
        } catch {
          resolve();
        }
      });
    }
  }
  db?.close();
  refreshStats();
  return addedFaces;
}

async function indexSystemFontList(fonts: LocalFontData[]) {
  for (const item of fonts) {
    const id = `system:${item.postscriptName || item.fullName}`;
    if (entries.has(id)) continue;
    const names = [item.postscriptName, item.fullName, item.family].filter(Boolean);
    const styleText = `${item.style} ${item.fullName} ${item.postscriptName}`;
    const weight = weightFromFontName(styleText) ?? (/bold|粗/i.test(styleText) ? 700 : 400);
    const italic = /italic|oblique|斜/i.test(styleText);
    entries.set(id, {
      id,
      displayName: item.fullName || item.family || item.postscriptName,
      keys: expandKeys(names),
      weight,
      italic,
      subfont: -1, // Resolved lazily if TTC
      source: 'system',
      loadBytes: () => {
        let promise = byteCache.get(id);
        if (!promise) {
          promise = item.blob().then(async (blob) => new Uint8Array(await blob.arrayBuffer()));
          byteCache.set(id, promise);
          void promise.catch(() => byteCache.delete(id));
        }
        return promise;
      },
    });
  }
  systemFontAuthorized.value = true;
  refreshStats();
}

export async function requestSystemFonts(): Promise<boolean> {
  if (!supportsSystemFontAccess || !window.queryLocalFonts) return false;
  systemFontPromptAttempted = true;
  try {
    const list = await window.queryLocalFonts();
    if (list.length > 0) {
      await indexSystemFontList(list);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function promptSystemFontsOnGesture(): void {
  if (!supportsSystemFontAccess || systemFontAuthorized.value || systemFontPromptAttempted) {
    return;
  }
  void requestSystemFonts();
}

export async function initLocalFonts(): Promise<void> {
  if (initialized) return;
  initialized = true;
  await restoreImportedFonts();
  if (!supportsSystemFontAccess || typeof navigator === 'undefined' || !navigator.permissions) {
    return;
  }
  try {
    const status = await navigator.permissions.query({
      name: 'local-fonts' as PermissionName,
    });
    if (status.state === 'granted') {
      await requestSystemFonts();
    }
  } catch {
    /* Browser does not expose 'local-fonts' in navigator.permissions. */
  }
}

const CORE_CJK_CANDIDATE_KEYS = [
  'kaiti',
  'fangsong',
  'simsun',
  'simhei',
  'microsoftyahei',
  'dengxian',
];

export async function findCoreCjkLocalCandidates(): Promise<CustomFontPayload[]> {
  if (!initialized) await initLocalFonts();
  const results: CustomFontPayload[] = [];
  const seen = new Set<string>();
  for (const groupKey of CORE_CJK_CANDIDATE_KEYS) {
    const match = await findMatchingLocalFont(groupKey, {
      weight: 400,
      bold: false,
      italic: false,
    });
    if (match && !seen.has(match.id)) {
      seen.add(match.id);
      results.push(match);
    }
  }
  return results;
}

export async function findMatchingLocalFont(
  pdfFontName: string,
  style: { weight?: number | null; bold?: boolean; italic?: boolean } = {},
): Promise<CustomFontPayload | undefined> {
  if (!pdfFontName || isGenericPdfFontName(pdfFontName)) return undefined;
  if (!initialized) await initLocalFonts();
  const targetKeys = expandKeys([pdfFontName]);
  if (!targetKeys.size) return undefined;

  const candidates: LocalFontEntry[] = [];
  for (const entry of entries.values()) {
    for (const key of targetKeys) {
      if (entry.keys.has(key)) {
        candidates.push(entry);
        break;
      }
    }
  }
  if (!candidates.length) return undefined;

  const desiredWeight =
    typeof style.weight === 'number' && Number.isFinite(style.weight)
      ? style.weight
      : style.bold
        ? 700
        : (weightFromFontName(pdfFontName) ?? 400);
  const desiredItalic = style.italic ?? /italic|oblique|斜/i.test(pdfFontName);

  candidates.sort((a, b) => {
    // Prefer user-imported exact matches slightly, then closest weight and italic match
    const scoreA =
      Math.abs(a.weight - desiredWeight) * 10 +
      (a.italic !== desiredItalic ? 150 : 0) +
      (a.source === 'imported' ? -1 : 0);
    const scoreB =
      Math.abs(b.weight - desiredWeight) * 10 +
      (b.italic !== desiredItalic ? 150 : 0) +
      (b.source === 'imported' ? -1 : 0);
    return scoreA - scoreB;
  });

  const best = candidates[0]!;
  const bytes = await best.loadBytes();
  let subfont = best.subfont;
  let actualWeight = best.weight;
  let actualItalic = best.italic;

  if (subfont < 0) {
    const faces = parseFontFaces(bytes);
    if (faces.length <= 1) {
      subfont = 0;
      if (faces[0]) {
        actualWeight = faces[0].weight;
        actualItalic = faces[0].italic;
      }
    } else {
      // Match the right subfont inside a .ttc collection
      let bestFace = faces[0]!;
      let bestScore = Infinity;
      for (const face of faces) {
        const faceKeys = expandKeys(face.names);
        let matchesTarget = false;
        for (const key of targetKeys) {
          if (faceKeys.has(key)) {
            matchesTarget = true;
            break;
          }
        }
        const score =
          (matchesTarget ? 0 : 500) +
          Math.abs(face.weight - desiredWeight) * 10 +
          (face.italic !== desiredItalic ? 150 : 0);
        if (score < bestScore) {
          bestScore = score;
          bestFace = face;
        }
      }
      subfont = bestFace.subfont;
      actualWeight = bestFace.weight;
      actualItalic = bestFace.italic;
    }
    best.subfont = subfont;
    best.weight = actualWeight;
    best.italic = actualItalic;
  }

  return {
    id: best.id,
    label: best.displayName,
    bytes,
    subfont,
    weight: actualWeight,
    italic: actualItalic,
  };
}
