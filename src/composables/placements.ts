import { fontAppearance, fontFamily } from './fonts';
export type PlacementKind = 'text' | 'stamp' | 'signature';
let placementSequence = 0;

// UI identifiers must also work on mobile devices opening a LAN HTTP address.
export function createPlacementId() {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `field-${Date.now().toString(36)}-${(++placementSequence).toString(36)}`;
}
export interface Placement {
  id: string;
  kind: PlacementKind;
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  text: string;
  size: number;
  color: string;
  image?: string;
  fontId?: string;
  bold?: boolean;
  italic?: boolean;
  weight?: number | null;
}
export const placementLabels: Record<PlacementKind, string> = {
  text: '文本框',
  stamp: '签章',
  signature: '手写签名',
};
export function placementSize(kind: PlacementKind) {
  return {
    width: kind === 'text' ? 200 : kind === 'stamp' ? 80 : 100,
    height: kind === 'text' ? 21 : kind === 'stamp' ? 80 : 42,
  };
}

export function movePlacementToPage(
  field: Placement,
  target: { page: number; left: number; top: number; width: number; height: number },
  pointer: { x: number; y: number },
  grab: { x: number; y: number },
  zoom: number,
): Placement {
  const width = Math.min(field.width, target.width);
  const height = Math.min(field.height, target.height);
  return {
    ...field,
    page: target.page,
    width,
    height,
    x: Math.max(0, Math.min(target.width - width, (pointer.x - target.left) / zoom - grab.x)),
    y: Math.max(0, Math.min(target.height - height, (pointer.y - target.top) / zoom - grab.y)),
  };
}
export interface ExportPlacement extends Placement {
  lines?: string[];
  baseline?: number;
}
export function textLayout(field: Placement, shrink = true) {
  const context = document.createElement('canvas').getContext('2d')!;
  context.fontKerning = 'none';
  const requested = Number.isFinite(field.size) ? Math.max(0.1, Math.min(144, field.size)) : 16;
  function layout(size: number) {
    const appearance = fontAppearance(field.fontId, field);
    context.font = `${appearance.italic ? 'italic ' : ''}${appearance.weight} ${size}px ${fontFamily(field.fontId, field)}`;
    const lines: string[] = [];
    for (const paragraph of field.text.split('\n')) {
      let line = '';
      for (const character of paragraph) {
        if (line && context.measureText(line + character).width > field.width) {
          lines.push(line);
          line = '';
        }
        line += character;
      }
      lines.push(line);
    }
    return lines;
  }

  function fits(size: number, lines: string[]) {
    return (
      lines.length * size * 1.4 <= field.height &&
      lines.every((line) => context.measureText(line).width <= field.width)
    );
  }
  let size = requested;
  let lines = layout(size);
  if (shrink && !fits(size, lines)) {
    let lower = 0.1;
    let upper = requested;
    for (let attempt = 0; attempt < 20; attempt++) {
      const middle = (lower + upper) / 2;
      if (fits(middle, layout(middle))) lower = middle;
      else upper = middle;
    }
    size = lower;
    lines = layout(size);
  }
  const metrics = context.measureText('Hg国');
  const ascent = metrics.fontBoundingBoxAscent ?? metrics.actualBoundingBoxAscent;
  const descent = metrics.fontBoundingBoxDescent ?? metrics.actualBoundingBoxDescent;
  const baseline = (size * 1.4 - ascent - descent) / 2 + ascent;
  return { lines, baseline, size };
}

export function growTextBox(field: Placement): Placement {
  if (field.kind !== 'text') return field;
  if (!field.text) return { ...field, height: Math.max(16, field.height) };
  const layout = textLayout(field, false);
  const height = Math.max(field.height, Math.ceil(layout.lines.length * layout.size * 1.4));
  return height === field.height ? field : { ...field, height };
}
