import catalog from '../assets/font-catalog.json';

export const builtinFonts = catalog.fonts;
export const fontFamilies = catalog.families;
export const fontGroups = [
  ...new Set([
    '中文正文',
    '楷体与仿宋',
    '中文圆体与手写',
    '书法字体',
    '英文无衬线',
    '英文衬线',
    '英文等宽',
    ...fontFamilies.map((family) => family.group),
  ]),
];
export const defaultFontId = 'noto-sans-sc';
export type FontAssets = Record<string, Uint8Array>;
export interface TextStyle {
  weight?: number | null;
  bold?: boolean;
  italic?: boolean;
}
export const weightLabels: Record<number, string> = {
  100: '极细',
  200: '特细',
  300: '细体',
  400: '常规',
  500: '中等',
  600: '中粗',
  700: '粗体',
  800: '特粗',
  900: '重黑',
};
export function weightLabel(weight?: number | null) {
  return weight == null ? '字重未知' : `${weightLabels[weight] ?? '自定义'} · ${weight}`;
}

export function readableFontName(name: string) {
  const value = name.replace(/^[A-Z]{6}\+/, '').trim();
  return !!value && !/[?\uFFFD\x00-\x1f]/.test(value) && /[\p{L}\p{N}]/u.test(value);
}

export function isGenericPdfFontName(name: string) {
  if (!readableFontName(name)) return true;
  const clean = name.replace(/^[A-Z]{6}\+/, '').trim();
  return /^(unnamed.*|cidfont.*|font[-_ ]?\d*|tt\d+|t3[-_ ]?\d*|f\d+|c\d+[-_]\d+|custom.*|identity[-_]?[hv]|default)$/i.test(
    clean,
  );
}

export function fontDisplayName(name: string) {
  return readableFontName(name) ? name.replace(/^[A-Z]{6}\+/, '') : '字体名称无法识别';
}

export function weightFromFontName(name: string): number | null {
  if (/extra.?light|ultra.?light|特细/i.test(name)) return 200;
  if (/thin|hairline|极细/i.test(name)) return 100;
  if (/semi.?bold|demi|中粗/i.test(name)) return 600;
  if (/extra.?bold|ultra.?bold|特粗/i.test(name) && !/black/i.test(name)) return 800;
  if (/black|heavy|重黑/i.test(name)) return 900;
  if (/bold|粗/i.test(name)) return 700;
  if (/medium|中等/i.test(name)) return 500;
  if (/light|细体/i.test(name)) return 300;
  if (
    /regular|normal|book|roman|常规|标准|simsun|nsimsun|simhei|msyh|yahei|dengxian|stsong|stheiti|stkaiti|stfangsong|kaiti|fangsong|arial|helvetica|calibri|cambria|courier|times|宋体|新宋体|黑体|微软雅黑|等线|楷体|仿宋/i.test(
      name,
    )
  )
    return 400;
  return null;
}

export function fontTraits(name: string) {
  const weight = weightFromFontName(name);
  return {
    weight,
    bold: weight !== null && weight >= 600,
    italic: /italic|oblique|slant|斜/i.test(name),
  };
}

export function fontDefinition(id?: string) {
  return (
    builtinFonts.find((font) => font.id === id) ??
    builtinFonts.find((font) => font.familyId === id && font.weight === 400 && !font.italic) ??
    builtinFonts[0]!
  );
}

export function familyDefinition(id?: string) {
  const familyId = builtinFonts.find((font) => font.id === id)?.familyId ?? id;
  return fontFamilies.find((family) => family.id === familyId) ?? fontFamilies[0]!;
}

function knownFamily(name: string) {
  const family = name.replace(/^[A-Z]{6}\+/, '').toLowerCase();
  const compactFamily = family.replace(/[^a-z0-9\u4e00-\u9fff]/g, '');
  for (const item of fontFamilies) {
    if (item.id.startsWith('noto-')) continue;
    const compact = item.id.replace(/[^a-z0-9]/g, '');
    if (compactFamily.includes(compact)) return item.id;
  }
  if (/fangsong|stfangsong|simfang|fzfs|仿宋/.test(compactFamily)) return 'zhuque-fangsong';
  if (/zhenkai|臻楷/.test(compactFamily)) return 'zhenkai';
  if (/kaiti|stkaiti|simkai|fzkai|fzkt|kai|楷|^hyc1gj$/.test(compactFamily)) return 'wenkai';
  if (
    /simsun|nsimsun|stsong|songti|fzxbs|xiaobiaosong|shusong|fzss|zhongsong|pmingliu|mingliu|song|sung|ming|宋|明体|小标宋|serifcjk|serifsc/.test(
      compactFamily,
    )
  )
    return 'noto-serif-sc';
  if (
    /simhei|stheiti|stheit|heiti|yahei|msyh|dengxian|pingfang|sourcehansans|notosanscjk|notosanssc|hiraginosans|fzhei|fzht|youyuan|黑体|雅黑|等线|苹方|幼圆/.test(
      compactFamily,
    )
  )
    return 'noto-sans-sc';
  if (/courier|consolas|menlo|monaco|firacode|jetbrainsmono|mono|等宽/.test(compactFamily))
    return 'noto-mono';
  if (/notosans/.test(compactFamily) && !/cjk|sanssc/.test(compactFamily)) return 'noto-sans';
  if (
    /times|georgia|cambria|garamond|palatino|bookantiqua|nimbusroman|notoserif|liberationserif/.test(
      compactFamily,
    )
  )
    return 'noto-serif';
  if (
    /arial|helvetica|calibri|segoe|tahoma|verdana|trebuchet|nimbussans|liberationsans/.test(
      compactFamily,
    )
  )
    return 'noto-sans';
  return undefined;
}

export function matchOriginalFont(name = '') {
  return knownFamily(name) ?? defaultFontId;
}

export function needsVisualMatch(name: string, text: string) {
  return (isGenericPdfFontName(name) || !knownFamily(name)) && /\p{Script=Han}/u.test(text);
}

function requestedStyle(choice?: string, originalName?: string, style: TextStyle = {}) {
  const base = fontDefinition(
    choice && choice !== 'auto' ? choice : matchOriginalFont(originalName),
  );
  const namedWeight = originalName ? weightFromFontName(originalName) : null;
  const weight =
    typeof style.weight === 'number' && Number.isFinite(style.weight)
      ? Math.max(100, Math.min(900, style.weight))
      : style.bold !== undefined
        ? style.bold
          ? 700
          : 400
        : (namedWeight ?? base.weight);
  const italic = style.italic ?? (originalName ? fontTraits(originalName).italic : base.italic);
  return { base, weight, italic };
}

export function resolveFontId(choice?: string, originalName?: string, style: TextStyle = {}) {
  const { base, weight, italic } = requestedStyle(choice, originalName, style);
  const candidates = builtinFonts.filter(
    (font) => font.familyId === base.familyId && (italic || !font.italic),
  );
  return (
    candidates.sort(
      (a, b) =>
        Math.abs(a.weight - weight) * 10 +
        Number(a.italic !== italic) -
        Math.abs(b.weight - weight) * 10 -
        Number(b.italic !== italic),
    )[0]?.id ?? base.id
  );
}

export function fontAppearance(id?: string, style: TextStyle = {}) {
  const requested = requestedStyle(id, undefined, style);
  const resolved = fontDefinition(resolveFontId(id, undefined, style));
  return {
    id: resolved.id,
    weight: requested.weight,
    bold: requested.weight >= 600,
    italic: requested.italic,
    syntheticBold: requested.weight >= 600 && resolved.weight < requested.weight,
    syntheticItalic: requested.italic && !resolved.italic,
  };
}

export function fontBaseUrl() {
  const configured = (import.meta.env.VITE_FONT_BASE_URL as string | undefined)?.trim();
  const base = configured || `${import.meta.env.BASE_URL}fonts/`;
  return new URL(base.endsWith('/') ? base : `${base}/`, location.origin).href;
}

export function fontFamily(id?: string, style: TextStyle = {}) {
  return `"PDF-${resolveFontId(id, undefined, style)}", "PDF Noto Sans", sans-serif`;
}
const loaded = new Map<string, Promise<void>>();
export function ensureFont(id?: string, style: TextStyle = {}) {
  const font = fontDefinition(resolveFontId(id, undefined, style));
  let promise = loaded.get(font.id);
  if (!promise) {
    promise = (async () => {
      const face = new FontFace(`PDF-${font.id}`, `url("${fontBaseUrl()}${font.file}")`, {
        weight: String(font.weight),
        style: font.italic ? 'italic' : 'normal',
      });
      await face.load();
      document.fonts.add(face);
    })();
    loaded.set(font.id, promise);
    void promise.catch(() => loaded.delete(font.id));
  }
  return promise;
}

let baseFontPromise: Promise<void> | undefined;
export function ensureBaseFont() {
  if (!baseFontPromise) {
    baseFontPromise = (async () => {
      const face = new FontFace(
        'PDF Noto Sans',
        `url("${fontBaseUrl()}NotoSansCJKsc-Regular.otf")`,
        { weight: '400', style: 'normal' },
      );
      await face.load();
      document.fonts.add(face);
    })();
    void baseFontPromise.catch(() => {
      baseFontPromise = undefined;
    });
  }
  return baseFontPromise;
}
