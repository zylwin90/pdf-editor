import * as mupdf from 'mupdf';
import type { ExportPlacement } from './placements';

export interface TextRegion {
	id: string;
	text: string;
	bounds: mupdf.Rect;
	origin: mupdf.Point;
	size: number;
	font: string;
	color: string;
	editable: boolean;
}

interface InternalRegion extends TextRegion {
	sourceFont: mupdf.Font;
	quads: mupdf.Quad[];
}

export interface TextChange {
	regionId?: string;
	text: string;
	x: number;
	y: number;
	size: number;
	color: string;
}

function extract(page: mupdf.PDFPage): InternalRegion[] {
	const structured = page.toStructuredText('');
	const regions: InternalRegion[] = [];
	let current: InternalRegion | undefined;
	let horizontal = true;
	structured.walk({
		beginLine(_bounds, writingMode, direction) {
			current = undefined;
			horizontal = writingMode === 0 && Math.abs(direction[1]) < 0.01 && direction[0] > 0.99;
		},

		onChar(character, origin, font, size, quad, color) {
			const rgb = color.length === 1 ? [color[0], color[0], color[0]] : color.slice(0, 3);
			const hex =
				'#' +
				rgb
					.map(value =>
						Math.round(Math.max(0, Math.min(1, value)) * 255)
							.toString(16)
							.padStart(2, '0')
					)
					.join('');
			if (
				!current ||
				current.font !== font.getName() ||
				Math.abs(current.size - size) > 0.1 ||
				current.color !== hex
			) {
				current = {
					id: String(regions.length),
					text: '',
					bounds: [Infinity, Infinity, -Infinity, -Infinity],
					origin: [...origin],
					size,
					font: font.getName(),
					sourceFont: font,
					quads: [],
					color: hex,
					editable: horizontal
				};
				regions.push(current);
			}
			current.text += character;
			current.quads.push([...quad]);
			for (let i = 0; i < 8; i += 2) {
				current.bounds[0] = Math.min(current.bounds[0], quad[i]!);
				current.bounds[1] = Math.min(current.bounds[1], quad[i + 1]!);
				current.bounds[2] = Math.max(current.bounds[2], quad[i]!);
				current.bounds[3] = Math.max(current.bounds[3], quad[i + 1]!);
			}
		},

		endLine() {
			current = undefined;
		}
	});
	structured.destroy();
	return regions.filter(region => region.text.trim());
}

export function inspectPage(data: Uint8Array, pageIndex: number) {
	const document = new mupdf.PDFDocument(data);
	try {
		const page = document.loadPage(pageIndex);
		try {
			return extract(page).map(({ sourceFont: _font, quads: _quads, ...region }) => region);
		} finally {
			page.destroy();
		}
	} finally {
		document.destroy();
	}
}

export function changeText(
	data: Uint8Array,
	pageIndex: number,
	change: TextChange,
	fallbackBytes: Uint8Array
) {
	if (!Number.isFinite(change.size) || change.size < 6 || change.size > 144)
		throw new Error('字号必须在 6 到 144 之间。');
	if (!Number.isFinite(change.x) || !Number.isFinite(change.y))
		throw new Error('请输入有效的文字位置。');
	if (!/^#[0-9a-f]{6}$/i.test(change.color)) throw new Error('请选择有效的文字颜色。');
	// Work on a new document so a failed replacement never changes the active file.
	const document = new mupdf.PDFDocument(data);
	const page = document.loadPage(pageIndex);
	let fallback: mupdf.Font | undefined;
	try {
		const regions = extract(page);
		const original =
			change.regionId === undefined
				? undefined
				: regions.find(region => region.id === change.regionId);
		if (change.regionId !== undefined && !original)
			throw new Error('原文字已变化，请重新选择。');
		if (original && !original.editable) throw new Error('暂不支持修改旋转或竖排文字。');
		let font = original?.sourceFont;
		if (
			!font ||
			[...change.text].some(
				character =>
					character !== '\n' && font!.encodeCharacter(character.codePointAt(0)!) === 0
			)
		) {
			fallback = new mupdf.Font('Noto Sans CJK SC', fallbackBytes);
			font = fallback;
		}
		for (const character of change.text) {
			if (character !== '\n' && !font.encodeCharacter(character.codePointAt(0)!))
				throw new Error(`字体不支持字符「${character}」。`);
		}
		const usedFallback = !!fallback && !!original;
		if (original) {
			const annotation = page.createAnnotation('Redact');
			// A narrow band inside each character removes its text operator without
			// touching nearby lines. No fill, image removal, or line-art removal.
			annotation.setQuadPoints(
				original.quads.map(quad => {
					const top = quad[1] + (quad[5] - quad[1]) * 0.35;
					const bottom = quad[1] + (quad[5] - quad[1]) * 0.65;
					return [
						quad[0] + 0.01,
						top,
						quad[2] - 0.01,
						top,
						quad[4] + 0.01,
						bottom,
						quad[6] - 0.01,
						bottom
					] as mupdf.Quad;
				})
			);
			annotation.applyRedaction(
				0,
				mupdf.PDFPage.REDACT_IMAGE_NONE,
				mupdf.PDFPage.REDACT_LINE_ART_NONE,
				mupdf.PDFPage.REDACT_TEXT_REMOVE
			);
		}
		if (change.text) {
			const pageObject = page.getObject();
			const resources = document.newDictionary();
			pageObject
				.getInheritable('Resources')
				.forEach((value, key) => resources.put(key, value));
			const fonts = document.newDictionary();
			resources.get('Font').forEach((value, key) => fonts.put(key, value));
			const fontKey = 'PaperText' + Date.now();
			fonts.put(fontKey, document.addFont(font));
			resources.put('Font', fonts);
			pageObject.put('Resources', resources);
			const inverse = mupdf.Matrix.invert(page.getTransform());
			const color = [1, 3, 5].map(
				offset => parseInt(change.color.slice(offset, offset + 2), 16) / 255
			);
			const commands = [
				'q',
				inverse.join(' ') + ' cm',
				color.join(' ') + ' rg',
				'BT',
				`/${fontKey} ${change.size} Tf`
			];
			change.text.split('\n').forEach((line, index) => {
				const encoded = [...line]
					.map(character =>
						font!
							.encodeCharacter(character.codePointAt(0)!)
							.toString(16)
							.padStart(4, '0')
					)
					.join('');
				commands.push(
					`1 0 0 -1 ${change.x} ${change.y + index * change.size * 1.4} Tm <${encoded}> Tj`
				);
			});
			commands.push('ET', 'Q');
			const contents = document.newArray();
			const existing = pageObject.get('Contents');
			// Isolate any graphics state left by the original page contents.
			contents.push(document.addStream('q\n', {}));
			if (existing.isArray()) existing.forEach(value => contents.push(value));
			else if (!existing.isNull()) contents.push(existing);
			contents.push(document.addStream('Q\n' + commands.join('\n'), {}));
			pageObject.put('Contents', contents);
		}
		const buffer = document.saveToBuffer('garbage=4,compress=yes');
		try {
			return { data: buffer.asUint8Array().slice(), usedFallback };
		} finally {
			buffer.destroy();
		}
	} finally {
		fallback?.destroy();
		page.destroy();
		document.destroy();
	}
}

export function writePlacements(
	data: Uint8Array,
	fields: ExportPlacement[],
	fallbackBytes: Uint8Array
) {
	const document = new mupdf.PDFDocument(data);
	const font = new mupdf.Font('Noto Sans CJK SC', fallbackBytes);
	try {
		const textFont = fields.some(field => field.kind === 'text' && field.text.trim())
			? document.addFont(font)
			: undefined;
		for (let index = 0; index < document.countPages(); index++) {
			const items = fields.filter(field => field.page === index + 1);
			if (!items.length) continue;
			const page = document.loadPage(index);
			try {
				const bounds = page.getBounds();
				const object = page.getObject();
				const resources = document.newDictionary();
				object
					.getInheritable('Resources')
					.forEach((value, key) => resources.put(key, value));
				const fonts = document.newDictionary();
				resources.get('Font').forEach((value, key) => fonts.put(key, value));
				const images = document.newDictionary();
				resources.get('XObject').forEach((value, key) => images.put(key, value));
				const prefix = 'PaperComponent' + Date.now();
				if (textFont) fonts.put(prefix, textFont);
				const commands = ['q', mupdf.Matrix.invert(page.getTransform()).join(' ') + ' cm'];
				for (const field of items) {
					if (
						![field.x, field.y, field.width, field.height].every(Number.isFinite) ||
						field.width <= 0 ||
						field.height <= 0 ||
						field.x < 0 ||
						field.y < 0 ||
						field.x + field.width > bounds[2] - bounds[0] + 0.1 ||
						field.y + field.height > bounds[3] - bounds[1] + 0.1
					)
						throw new Error('组件超出页面，请调整位置和大小。');
					if (field.kind === 'text') {
						if (!field.text.trim()) continue;
						if (
							!Number.isFinite(field.size) ||
							field.size < 0.1 ||
							field.size > 144 ||
							!/^#[0-9a-f]{6}$/i.test(field.color)
						)
							throw new Error('请检查文本框字号和颜色。');
						const lines = field.lines ?? field.text.split('\n');
						const baseline = field.baseline ?? field.size * 1.136;
						if (
							!Number.isFinite(baseline) ||
							lines.length * field.size * 1.4 > field.height + 0.5
						)
							throw new Error('文本框高度不足，请增大文本框或缩小字号。');
						const color = [1, 3, 5].map(
							offset => parseInt(field.color.slice(offset, offset + 2), 16) / 255
						);
						commands.push(
							'q',
							`${field.x} ${field.y} ${field.width} ${field.height} re W n`,
							color.join(' ') + ' rg',
							'BT',
							`/${prefix} ${field.size} Tf`
						);
						lines.forEach((line, lineIndex) => {
							const encoded = [...line]
								.map(character => {
									const glyph = font.encodeCharacter(character.codePointAt(0)!);
									if (!glyph) throw new Error(`字体不支持字符「${character}」。`);
									return glyph.toString(16).padStart(4, '0');
								})
								.join('');
							commands.push(
								`1 0 0 -1 ${field.x} ${field.y + baseline + lineIndex * field.size * 1.4} Tm <${encoded}> Tj`
							);
						});
						commands.push('ET', 'Q');
					} else if (field.image) {
						if (!field.image.startsWith('data:image/png;base64,'))
							throw new Error('签章或签名图片格式无效。');
						const imageBytes = Uint8Array.from(
							atob(field.image.split(',')[1]!),
							character => character.charCodeAt(0)
						);
						const image = new mupdf.Image(imageBytes);
						try {
							const scale = Math.min(
								field.width / image.getWidth(),
								field.height / image.getHeight()
							);
							const width = image.getWidth() * scale;
							const height = image.getHeight() * scale;
							const key = prefix + '_' + field.id.replace(/[^a-z0-9]/gi, '');
							images.put(key, document.addImage(image));
							commands.push(
								'q',
								`${width} 0 0 ${-height} ${field.x + (field.width - width) / 2} ${field.y + (field.height + height) / 2} cm`,
								`/${key} Do`,
								'Q'
							);
						} finally {
							image.destroy();
						}
					}
				}
				commands.push('Q');
				resources.put('Font', fonts);
				resources.put('XObject', images);
				object.put('Resources', resources);
				const contents = document.newArray();
				contents.push(document.addStream('q\n', {}));
				const existing = object.get('Contents');
				if (existing.isArray()) existing.forEach(value => contents.push(value));
				else if (!existing.isNull()) contents.push(existing);
				contents.push(document.addStream('Q\n' + commands.join('\n'), {}));
				object.put('Contents', contents);
			} finally {
				page.destroy();
			}
		}
		const result = document.saveToBuffer('garbage=4,compress=yes');
		try {
			return result.asUint8Array().slice();
		} finally {
			result.destroy();
		}
	} finally {
		font.destroy();
		document.destroy();
	}
}
