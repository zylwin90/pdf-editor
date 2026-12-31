import * as pdf from 'mupdf';

interface Source {
  text: string;
  origin: pdf.Point;
  sourceReference?: pdf.PDFObject;
  sourceCodeBytes: 1 | 2;
  glyphMap: Map<number, number>;
  size: number;
  xScale: number;
  origins: pdf.Point[];
  virtualSpaces: number[];
}
interface Token {
  start: number;
  end: number;
  value: string;
}
interface Slot {
  token: Token;
  hex: string;
  at: number;
  font: string;
  size: number;
  array: boolean;
  origin?: pdf.Point;
  rise: number;
  yDirection: number;
}
export interface ReplacementGlyph {
  code: number;
  font?: string;
  bytes: number;
  width: number;
  scale?: number;
  yOffsetFactor?: number;
}

const number = (n: number) => Number(n.toFixed(6)).toString();
const delim = /[\x00\t\n\f\r ()<>\[\]{}\/%]/;
function* tokens(s: string): Generator<Token> {
  let i = 0;
  while (i < s.length) {
    const start = i,
      c = s[i++]!;
    if (/[\x00\t\n\f\r ]/.test(c)) continue;
    if (c === '%') {
      while (i < s.length && !/[\r\n]/.test(s[i]!)) i++;
      continue;
    }
    if (c === '(') {
      let depth = 1;
      while (i < s.length && depth) {
        const ch = s[i++];
        if (ch === '\\') i++;
        else if (ch === '(') depth++;
        else if (ch === ')') depth--;
      }
      if (depth) return;
    } else if ((c === '<' || c === '>') && s[i] === c) i++;
    else if (c === '<') {
      const end = s.indexOf('>', i);
      if (end < 0) return;
      i = end + 1;
    } else if (c === '/' || !delim.test(c)) {
      while (i < s.length && !delim.test(s[i]!)) i++;
    }
    yield { start, end: i, value: s.slice(start, i) };
  }
}

function hexString(token: string) {
  if (token.startsWith('<')) {
    const hex = token.slice(1, -1).replace(/\s/g, '');
    return hex.length % 2 ? hex + '0' : hex;
  }
  const literal = token
    .slice(1, -1)
    .replace(/\r\n?/g, '\n')
    .replace(/\\([0-7]{1,3}|[\s\S])/g, (_, ch: string) => {
      if (/^[0-7]/.test(ch)) return String.fromCharCode(parseInt(ch, 8) & 255);
      return (
        ({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '\n': '' } as Record<string, string>)[ch] ??
        ch
      );
    });
  return [...literal].map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');
}

// Locate the text by its actual PDF character codes AND transformed baseline.
// Do not search/replace raw bytes: a page may repeat the same label many times.
function locate(s: string, page: pdf.PDFPage, source: Source) {
  const fonts = page.getObject().getInheritable('Resources').get('Font');
  if (fonts.isNull()) return;
  const ref = source.sourceReference!;
  const width = source.sourceCodeBytes * 2;
  const expected = [...source.text].map((c) => source.glyphMap.get(c.codePointAt(0)!));
  if (!expected.length || expected.some((code) => code === undefined)) return;
  let state = {
    ctm: page.getTransform(),
    font: '',
    size: 0,
    rise: 0,
    leading: 0,
    mode: 0,
    match: false,
  };
  const stack: (typeof state)[] = [];
  let line: pdf.Matrix = pdf.Matrix.identity,
    positioned = false,
    inside = false;
  let operands: Token[] = [];
  let candidate: Slot[] = [];
  let found: Slot[] | undefined;
  function move(x: number, y: number) {
    line = pdf.Matrix.concat([1, 0, 0, 1, x, y], line);
    positioned = true;
  }
  for (const t of tokens(s)) {
    const op = t.value;
    if (op === 'BI') return; // binary inline image: leave this page to the guarded fallback
    if (op === 'BT') {
      inside = true;
      line = pdf.Matrix.identity;
      positioned = true;
    }
    if (op === 'ET') inside = false;
    if (
      op.startsWith('/') ||
      op.startsWith('(') ||
      op.startsWith('<') ||
      op === '[' ||
      op === ']' ||
      Number.isFinite(Number(op))
    ) {
      if (inside || operands.length < 6) operands.push(t);
      continue;
    }
    const args = operands;
    operands = [];
    const val = (n: number) => Number(args.at(-n)?.value);
    switch (op) {
      case 'q':
        stack.push({ ...state });
        break;
      case 'Q':
        state = stack.pop() ?? state;
        break;
      case 'cm':
        if (args.length === 6)
          state.ctm = pdf.Matrix.concat(args.map((a) => Number(a.value)) as pdf.Matrix, state.ctm);
        break;
      case 'Tf': {
        state.font = args.at(-2)?.value ?? '';
        state.size = val(1);
        const font = fonts.get(
          state.font
            .slice(1)
            .replace(/#([\da-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))),
        );
        state.match = !!ref.asIndirect() && font.asIndirect() === ref.asIndirect();
        if (
          !state.match &&
          !font.isNull() &&
          width === 4 &&
          font.get('Encoding').toString() === '/Identity-H'
        ) {
          const id = ref.get('DescendantFonts', 0).asIndirect();
          state.match = !!id && id === font.get('DescendantFonts', 0).asIndirect();
        }
        break;
      }
      case 'Tm':
        if (args.length === 6) {
          line = args.map((a) => Number(a.value)) as pdf.Matrix;
          positioned = true;
        }
        break;
      case 'TD':
        state.leading = -val(1);
        move(val(2), val(1));
        break;
      case 'Td':
        move(val(2), val(1));
        break;
      case 'TL':
        state.leading = val(1);
        break;
      case 'Ts':
        state.rise = val(1);
        break;
      case 'Tr':
        state.mode = val(1);
        break;
      case 'T*':
        move(0, -state.leading);
        break;
      case "'":
      case '"':
        candidate = [];
        positioned = false;
        break;
      case 'Tj':
      case 'TJ': {
        if (!inside || !state.match || state.mode >= 3 || !state.size) {
          candidate = [];
          positioned = false;
          break;
        }
        const matrix = pdf.Matrix.concat(line, state.ctm);
        for (const token of args) {
          if (token.value === '[' || token.value === ']') continue;
          if (!/^[<(]/.test(token.value)) {
            positioned = false;
            continue;
          }
          const hex = hexString(token.value);
          if (hex.length % width) return;
          for (let at = 0; at < hex.length; at += width) {
            const code = parseInt(hex.slice(at, at + width), 16);
            const origin: pdf.Point | undefined = positioned
              ? [matrix[4] + matrix[2] * state.rise, matrix[5] + matrix[3] * state.rise]
              : undefined;
            positioned = false;
            const point = source.origins[candidate.length];
            if (
              code !== expected[candidate.length] ||
              (origin && point && Math.hypot(origin[0] - point[0], origin[1] - point[1]) > 0.1)
            )
              candidate = [];
            if (
              !candidate.length &&
              (!origin ||
                code !== expected[0] ||
                Math.hypot(origin[0] - source.origin[0], origin[1] - source.origin[1]) > 0.1)
            )
              continue;
            candidate.push({
              token,
              hex,
              at,
              font: state.font,
              size: state.size,
              array: op === 'TJ',
              rise: state.rise,
              yDirection: Math.sign(matrix[3] * state.size),
              origin,
            });
            if (candidate.length === expected.length) {
              if (found) return;
              found = candidate;
              candidate = [];
            }
          }
        }
        break;
      }
    }
  }
  return found;
}

export function patchText(
  doc: pdf.PDFDocument,
  page: pdf.PDFPage,
  source: Source,
  text: string,
  encode: (unicode: number) => ReplacementGlyph | undefined,
  beforeNonIsolatedEdit: () => void,
) {
  if (!source.sourceReference || text.includes('\n')) return false;
  // MuPDF inserts virtual spaces for TJ kerning. They have no byte in the
  // string operand. Retain the adjustment when the gap itself is unchanged.
  if (source.virtualSpaces.length) {
    const old = [...source.text],
      next = [...text];
    const virtual = new Set(source.virtualSpaces);
    if (source.virtualSpaces.some((i) => next[i] !== ' ')) return false;
    source = {
      ...source,
      text: old.filter((_, i) => !virtual.has(i)).join(''),
      origins: source.origins.filter((_, i) => !virtual.has(i)),
    };
    text = next.filter((_, i) => !virtual.has(i)).join('');
  }
  const pageObj = page.getObject(),
    contents = pageObj.get('Contents');
  const streams: pdf.PDFObject[] = [];
  if (contents.isArray()) contents.forEach((o) => streams.push(o));
  else streams.push(contents);
  let s = '';
  const ranges: { start: number; end: number }[] = [];
  for (const obj of streams) {
    if (!obj.isStream()) return false;
    const stream = obj.readStream();
    try {
      const data = stream.asUint8Array();
      const start = s.length;
      for (let i = 0; i < data.length; i += 8192)
        s += String.fromCharCode(...data.subarray(i, i + 8192));
      ranges.push({ start, end: s.length });
      s += '\n';
    } finally {
      stream.destroy();
    }
  }
  const slots = locate(s, page, source);
  if (!slots) return false;
  const old = [...source.text],
    next = [...text],
    digits = source.sourceCodeBytes * 2;
  let left = 0,
    right = 0;
  while (left < old.length && old[left] === next[left]) left++;
  while (
    right < Math.min(old.length, next.length) - left &&
    old[old.length - right - 1] === next[next.length - right - 1]
  )
    right++;
  const removed = old.length - left - right;
  const added = next.slice(left, next.length - right);
  const first = slots[Math.min(left, slots.length - 1)]!;
  const changes = new Map<
    Token,
    { hex: string; edits: { at: number; count: number; value: string }[] }
  >();
  function splice(slot: Slot, at: number, count: number, value: string) {
    let group = changes.get(slot.token);
    if (!group) {
      group = { hex: slot.hex, edits: [] };
      changes.set(slot.token, group);
    }
    group.edits.push({ at, count, value });
  }

  function render(slot: Slot, g: ReplacementGlyph) {
    const hex = g.code.toString(16).padStart(g.bytes * 2, '0');
    if (!g.font) return hex;
    const close = slot.array ? '>] TJ' : '> Tj',
      open = slot.array ? '[<' : '<';
    // Calibration uses page coordinates (down positive). Ts follows the
    // text matrix's Y axis, which normally points up on the rendered page.
    const shift = g.yOffsetFactor
      ? number(slot.rise + slot.size * slot.yDirection * g.yOffsetFactor) + ' Ts '
      : '';
    return (
      close +
      ' /' +
      g.font +
      ' ' +
      number(slot.size * (g.scale ?? 1)) +
      ' Tf ' +
      shift +
      '<' +
      hex +
      '> Tj ' +
      (shift ? number(slot.rise) + ' Ts ' : '') +
      slot.font +
      ' ' +
      number(slot.size) +
      ' Tf ' +
      open
    );
  }
  // The user may type over some of the spaces separating two table cells.
  // Anchor the next column to its original x even for a replacement.
  const gapText = old
    .slice(left + removed)
    .join('')
    .match(/^ {2,}(?=\S)/)?.[0];
  const anchored =
    !!gapText &&
    slots[left + removed]?.token === first.token &&
    slots[left + removed + gapText.length]?.token === first.token;
  if (removed === added.length && !anchored) {
    for (let i = 0; i < removed; i++) {
      if (added[i] === old[left + i]) continue;
      const slot = slots[left + i]!,
        glyph = encode(added[i]!.codePointAt(0)!);
      if (!glyph) return false;
      splice(slot, slot.at, digits, render(slot, glyph));
    }
  } else {
    // Preserve the original TJ positioning of following columns by cancelling
    // the inserted advance at the padding boundary.
    const glyphs = added.map((c) => encode(c.codePointAt(0)!));
    if (glyphs.some((g) => !g)) return false;
    let body = glyphs.map((g) => render(first, g!)).join('');
    let consume = removed;
    if (anchored) {
      const advance = glyphs.reduce((a, g) => a + g!.width * (g!.scale ?? 1), 0);
      consume += gapText.length;
      const gap = source.origins[left + consume]![0] - source.origins[left]![0];
      if (advance * source.size * source.xScale >= gap)
        throw new Error('新增文字超出当前列，已保留原文。请减少字数或缩小字号。');
      // Consume padding rather than painting spaces over the inserted text.
      const em = source.size * source.xScale;
      const adjust = number((advance - gap / em) * 1000);
      body += first.array ? '> ' + adjust + ' <' : '> Tj [' + adjust + '] TJ <';
    }
    if (right && removed !== added.length && !anchored && slots[left + removed]?.origin)
      return false;
    splice(first, first.at + (left === slots.length ? digits : 0), consume ? digits : 0, body);
    for (let i = 1; i < consume; i++) {
      const slot = slots[left + i]!;
      splice(slot, slot.at, digits, '');
    }
  }
  if (!changes.size) return true;
  const replacements = new Map<Token, string>();
  for (const [token, { hex, edits }] of changes) {
    let output = hex;
    for (const e of edits.reverse())
      output = output.slice(0, e.at) + e.value + output.slice(e.at + e.count);
    replacements.set(token, '<' + output + '>');
  }
  const updated = doc.newArray();
  let applied = 0;
  for (const [i, range] of ranges.entries()) {
    let last = range.start;
    const parts: string[] = [];
    for (const [token, value] of replacements) {
      if (token.start < range.start || token.end > range.end) continue;
      parts.push(s.slice(last, token.start), value);
      last = token.end;
      applied++;
    }
    if (!parts.length) {
      updated.push(streams[i]!);
      continue;
    }
    parts.push(s.slice(last, range.end));
    const result = parts.join('');
    const bytes = new Uint8Array(result.length);
    for (let j = 0; j < bytes.length; j++) bytes[j] = result.charCodeAt(j);
    updated.push(doc.addStream(bytes, {}));
  }
  if (applied !== changes.size) return false;
  // In a final text operand ET discards the text matrix. A change here
  // cannot move later runs. All bytes outside the operand are copied verbatim.
  const isolated =
    !anchored &&
    changes.size === 1 &&
    first.token === slots.at(-1)?.token &&
    /^\s*(?:\]\s*TJ|Tj)\s+ET(?=\s|$)/.test(s.slice(first.token.end, first.token.end + 80));
  if (!isolated) beforeNonIsolatedEdit();
  pageObj.put('Contents', contents.isArray() ? updated : updated.get(0));
  return true;
}

// Bound memory on poster-size pages and copy before the WASM heap can grow.
export function snapshotPage(page: pdf.PDFPage) {
  const [x, y, r, b] = page.getBounds();
  const scale = Math.min(2, 1800 / Math.max(r - x, b - y, 1));
  const pixmap = page.toPixmap(
    pdf.Matrix.scale(scale, scale),
    pdf.ColorSpace.DeviceRGB,
    false,
    false,
  );
  try {
    return {
      scale,
      x: Math.floor(x * scale),
      y: Math.floor(y * scale),
      width: pixmap.getWidth(),
      height: pixmap.getHeight(),
      pixels: pixmap.getPixels().slice(),
    };
  } finally {
    pixmap.destroy();
  }
}

type Region = Source & { bounds: pdf.Rect };
type Draft = { text: string; size: number; x: number; y: number };
function editBounds(source: Region, change: Draft) {
  const lines = change.text.split('\n');
  const [l, t, r, b] = source.bounds;
  const extra = Math.max(0, [...change.text].length - [...source.text].length);
  const margin = Math.max(2, source.size * 0.14);
  const end =
    lines.length === 1 && change.size === source.size && change.x === source.origin[0]
      ? r + extra * change.size * source.xScale
      : change.x + Math.max(...lines.map((line) => [...line].length)) * change.size * source.xScale;
  const left = Math.min(l, change.x) - margin;
  const top = Math.min(t, change.y - change.size) - margin;
  let right = Math.max(r, end) + margin;
  // The extractor can group a complete table row into one text region.
  // The unchanged cells after a gap are still protected.
  if (change.size === source.size && lines.length === 1 && change.x === source.origin[0]) {
    for (const gap of source.text.matchAll(/ {2,}(?=\S)/g)) {
      const suffix = source.text.slice(gap.index + gap[0].length);
      if (!change.text.endsWith(suffix)) continue;
      const next = source.origins[[...source.text.slice(0, gap.index + gap[0].length)].length];
      if (next) right = Math.min(right, next[0] - 0.5);
      break;
    }
  }
  const bottom = Math.max(b, change.y + change.size * (0.35 + 1.4 * (lines.length - 1))) + margin;

  return { left, right, top, bottom };
}

// In-place edits copy non-text operators verbatim. Compare the actual painted
// glyphs instead of rasterizing the unchanged paths and images twice.
export function protectedText(page: pdf.PDFPage, source: Region, change: Draft) {
  const { left, right, top, bottom } = editBounds(source, change);
  const records: { key: string; matrix: pdf.Matrix }[] = [];
  function record(text: pdf.Text, ctm: pdf.Matrix, style: string) {
    text.walk({
      showGlyph(font, trm, gid, u) {
        const matrix = pdf.Matrix.concat(trm, ctm);
        const x = matrix[4],
          y = matrix[5];
        if (x >= left && x <= right && y >= top && y <= bottom) return;
        records.push({ key: [style, font.getName(), gid, u].join('/'), matrix });
      },
    });
  }
  const device = new pdf.Device({
    fillText(text, ctm, space, color, alpha) {
      record(text, ctm, ['fill', space.getName(), alpha, ...color].join(':'));
    },

    strokeText(text, stroke, ctm, space, color, alpha) {
      record(
        text,
        ctm,
        ['stroke', stroke.getLineWidth(), space.getName(), alpha, ...color].join(':'),
      );
    },
  });
  try {
    page.runPageContents(device, pdf.Matrix.identity);
    device.close();
  } finally {
    device.destroy();
  }
  return records;
}

export function verifyPage(
  before: ReturnType<typeof snapshotPage> | ReturnType<typeof protectedText>,
  bytes: Uint8Array,
  index: number,
  source: Source & { bounds: pdf.Rect },
  change: { text: string; size: number; x: number; y: number },
) {
  const doc = new pdf.PDFDocument(bytes);
  try {
    const page = doc.loadPage(index);
    try {
      const fail = () => {
        throw new Error('检测到修改会影响其他区域，已保留原文。');
      };
      if (Array.isArray(before)) {
        const actual = protectedText(page, source, change);
        if (before.length !== actual.length) fail();
        for (let i = 0; i < before.length; i++) {
          const prev = before[i]!,
            next = actual[i]!;
          // Floating point accumulation in TJ can differ by a few thousandths of a point.
          if (
            prev.key !== next.key ||
            prev.matrix.some((v, j) => Math.abs(v - next.matrix[j]!) > 0.005)
          )
            fail();
        }
        return;
      }
      const after = snapshotPage(page);
      if (after.width !== before.width || after.height !== before.height) fail();
      const bounds = editBounds(source, change);
      const left = bounds.left * before.scale - before.x,
        right = bounds.right * before.scale - before.x;
      const top = bounds.top * before.scale - before.y,
        bottom = bounds.bottom * before.scale - before.y;
      for (let y = 0; y < before.height; y++) {
        for (let x = 0; x < before.width; x++) {
          if (y >= top && y <= bottom && x >= left && x <= right) {
            x = Math.floor(right);
            continue;
          }
          const p = (y * before.width + x) * 3;
          for (let c = p; c < p + 3; c++) if (before.pixels[c] !== after.pixels[c]) fail();
        }
      }
    } finally {
      page.destroy();
    }
  } finally {
    doc.destroy();
  }
}
