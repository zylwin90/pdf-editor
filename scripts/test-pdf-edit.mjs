import assert from 'node:assert/strict';
import test from 'node:test';
import * as pdf from 'mupdf';
import { runnerImport } from 'vite';
import { resolve } from 'node:path';

const {
	module: { inspectPage, changeText }
} = await runnerImport(resolve('src/composables/pdfContent.ts'), { configFile: false });
function fixture(body) {
	const doc = new pdf.PDFDocument();
	const font = new pdf.Font('Helvetica');
	try {
		const ref = doc.addSimpleFont(font);
		const page = doc.addPage([0, 0, 440, 220], 0, { Font: { F: ref } }, body);
		doc.insertPage(-1, page);
		const buf = doc.saveToBuffer();
		try {
			return buf.asUint8Array().slice();
		} finally {
			buf.destroy();
		}
	} finally {
		font.destroy();
		doc.destroy();
	}
}

function edit(data, region, text) {
	const [x, y] = region.origin;
	return changeText(
		data,
		0,
		{
			regionId: region.id,
			x,
			y,
			text,
			size: region.size,
			color: region.color,
			fontId: 'auto',
			weight: region.weight,
			italic: region.italic,
			bold: region.bold
		},
		{}
	);
}
for (const mode of [0, 2]) {
	test('keeps repeated text, original color, spacing and rendering mode ' + mode, () => {
		const header = '0.15 0.3 0.6 rg 0.1 0.2 0.5 RG 0.4 w BT /F 14 Tf 0.2 Tc ' + mode + ' Tr ';
		const data = fixture(header + '1 0 0 1 30 165 Tm (Test) Tj 0 -35 Td [(Te) -30 (st)] TJ ET');
		const regions = inspectPage(data, 0);
		assert.equal(regions.length, 2);
		const result = edit(data, regions[1], 'Text');
		assert.ok(result.patched);
		const [first, second] = inspectPage(result.data, 0);
		assert.deepEqual(first, regions[0]);
		assert.equal(second.text, 'Text');
		for (const key of ['color', 'font', 'size', 'strokeWidth', 'origin', 'letterSpacing'])
			assert.deepEqual(second[key], regions[1][key]);
	});
}
test('keeps column after inserted text at original position', () => {
	const data = fixture('BT /F 12 Tf 25 165 Td (Name                Price) Tj ET');
	const r = inspectPage(data, 0)[0];
	const result = edit(data, r, r.text.replace('Name', 'NameABC'));
	assert.ok(result.patched);
	function position(bytes) {
		const doc = new pdf.PDFDocument(bytes),
			page = doc.loadPage(0);
		try {
			return page.search('Price')[0][0][0];
		} finally {
			page.destroy();
			doc.destroy();
		}
	}
	assert.ok(Math.abs(position(data) - position(result.data)) < 0.01);
});

test('rejects a rendering change outside the edited line', async () => {
	const {
		module: { snapshotPage, verifyPage }
	} = await runnerImport(resolve('src/composables/pdfTextPatch.ts'), { configFile: false });
	const base = 'BT /F 14 Tf 30 150 Td (Hello) Tj ET';
	const data = fixture(base);
	const region = inspectPage(data, 0)[0];
	const doc = new pdf.PDFDocument(data),
		page = doc.loadPage(0);
	try {
		const snapshot = snapshotPage(page);
		const change = {
			text: 'World',
			size: region.size,
			x: region.origin[0],
			y: region.origin[1]
		};
		assert.throws(
			() => verifyPage(snapshot, fixture(base + ' 20 20 40 40 re f'), 0, region, change),
			/其他区域/
		);
	} finally {
		page.destroy();
		doc.destroy();
	}
});
test('escaped characters survive a second edit and deletion', () => {
	const original = fixture(String.raw`BT /F 13 Tf 10 175 Td (A\(B\)C) Tj 0 -30 Td (Keep) Tj ET`);
	const r = inspectPage(original, 0)[0];
	assert.equal(r.text, 'A(B)C');
	const result = edit(original, r, 'A(D)C');
	assert.ok(result.patched);
	const updated = inspectPage(result.data, 0)[0];
	assert.equal(updated.text, 'A(D)C');
	const deleted = edit(result.data, updated, '');
	assert.ok(deleted.patched);
	assert.deepEqual(
		inspectPage(deleted.data, 0).map(r => r.text),
		['Keep']
	);
});

test('preserves a TJ gap represented as a synthetic space in the editor', () => {
	const data = fixture('BT /F 15 Tf 35 155 Td [(Title:) -250 (Sample)] TJ ET');
	const r = inspectPage(data, 0)[0];
	assert.equal(r.text, 'Title: Sample');
	const result = edit(data, r, r.text + 'ABC');
	assert.ok(result.patched);
	assert.equal(inspectPage(result.data, 0)[0].text, 'Title: SampleABC');
	const doc = new pdf.PDFDocument(result.data);
	try {
		const stream = doc.findPage(0).get('Contents').readStream();
		try {
			assert.match(stream.asString(), /-250/);
		} finally {
			stream.destroy();
		}
	} finally {
		doc.destroy();
	}
});

test('protects the next column even when the user types over padding', async () => {
	const {
		module: { protectedText, verifyPage }
	} = await runnerImport(resolve('src/composables/pdfTextPatch.ts'), { configFile: false });
	const row = 'BT /F 12 Tf 25 165 Td [(Name                Price) -20 (List)] TJ ET';
	const data = fixture(row);
	const region = inspectPage(data, 0)[0];
	const text = region.text.replace('Name   ', 'NameWWW');
	const updated = edit(data, region, text);
	assert.ok(updated.patched);
	const doc = new pdf.PDFDocument(data),
		page = doc.loadPage(0);
	try {
		const change = { text, size: region.size, x: region.origin[0], y: region.origin[1] };
		region.origins = [];
		region.origins[region.text.indexOf('Price')] = [
			page.search('Price')[0][0][0],
			region.origin[1]
		];
		const before = protectedText(page, region, change);
		assert.ok(before.length >= 5);
		verifyPage(before, updated.data, 0, region, change);
		assert.throws(
			() => verifyPage(before, fixture(row.replace('Price', 'Other')), 0, region, change),
			/其他区域/
		);
	} finally {
		page.destroy();
		doc.destroy();
	}
});

test('page-down fallback offset follows the text matrix and restores the original rise', async () => {
	const {
		module: { patchText }
	} = await runnerImport(resolve('src/composables/pdfTextPatch.ts'), { configFile: false });
	for (const direction of [1, -1]) {
		const doc = new pdf.PDFDocument(
			fixture('BT /F 20 Tf 2 Ts 1 0 0 ' + direction + ' 40 110 Tm (ABC) Tj ET')
		);
		const page = doc.loadPage(0);
		try {
			const y = 110 - direction * 2;
			const source = {
				text: 'ABC',
				origin: [40, y],
				origins: [[40, y]],
				sourceReference: page.getObject().get('Resources', 'Font', 'F'),
				sourceCodeBytes: 1,
				glyphMap: new Map([
					[65, 65],
					[66, 66],
					[67, 67]
				]),
				virtualSpaces: [],
				size: 20,
				xScale: 1
			};
			assert.ok(
				patchText(
					doc,
					page,
					source,
					'AXC',
					() => ({ font: 'F', bytes: 1, code: 88, width: 0.67, yOffsetFactor: 0.05 }),
					() => {}
				)
			);
			const out = doc.saveToBuffer();
			const saved = new pdf.PDFDocument(out.asUint8Array().slice());
			const updated = saved.loadPage(0);
			const positions = [];
			const device = new pdf.Device({
				fillText(text, ctm) {
					text.walk({
						showGlyph(_font, matrix) {
							positions.push(pdf.Matrix.concat(matrix, ctm)[5]);
						}
					});
				}
			});
			try {
				updated.runPageContents(device, pdf.Matrix.identity);
				device.close();
				assert.deepEqual(positions, [y, y + 1, y]);
			} finally {
				device.destroy();
				updated.destroy();
				saved.destroy();
				out.destroy();
			}
		} finally {
			page.destroy();
			doc.destroy();
		}
	}
});
