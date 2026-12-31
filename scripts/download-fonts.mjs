import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';
const root = fileURLToPath(new URL('../', import.meta.url));
const catalog = JSON.parse(
	await fs.readFile(path.join(root, 'src/assets/font-catalog.json'), 'utf8')
);
const output = path.join(root, 'public/fonts');
await fs.mkdir(output, { recursive: true });
function extractZip(bytes, entry) {
	const zip = Buffer.from(bytes);
	for (let offset = 0; offset <= zip.length - 46; offset++) {
		if (zip.readUInt32LE(offset) !== 0x02014b50) continue;
		const nameLength = zip.readUInt16LE(offset + 28);
		const name = zip.toString('utf8', offset + 46, offset + 46 + nameLength);
		if (name !== entry) continue;
		const local = zip.readUInt32LE(offset + 42);
		const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
		const compressed = zip.subarray(start, start + zip.readUInt32LE(offset + 20));
		const method = zip.readUInt16LE(offset + 10);
		if (method === 0) return compressed;
		if (method === 8) return inflateRawSync(compressed);
		throw Error(`Unsupported ZIP method: ${method}`);
	}
	throw Error(`Font missing from ZIP: ${entry}`);
}

function validFont(bytes) {
	if (bytes.length < 12 || !['OTTO', '\0\x01\0\0'].includes(bytes.toString('latin1', 0, 4)))
		return false;
	const tables = bytes.readUInt16BE(4);
	if (bytes.length < 12 + tables * 16) return false;
	for (let index = 0; index < tables; index++) {
		const entry = 12 + index * 16;
		if (bytes.readUInt32BE(entry + 8) + bytes.readUInt32BE(entry + 12) > bytes.length)
			return false;
	}
	return true;
}

async function download(url, file, archiveEntry) {
	const target = path.join(output, file);
	try {
		const existing = await fs.readFile(target);
		if (/\.(ttf|otf)$/.test(file) ? validFont(existing) : existing.length > 0) return;
	} catch {}
	const response = await fetch(url, { signal: AbortSignal.timeout(180000) });
	if (!response.ok) throw Error(`${response.status}: ${url}`);
	let bytes = new Uint8Array(await response.arrayBuffer());
	if (archiveEntry) bytes = extractZip(bytes, archiveEntry);
	if (/\.(ttf|otf)$/.test(file) && !validFont(Buffer.from(bytes)))
		throw Error(`Not a font: ${url}`);
	await fs.writeFile(target, bytes);
	console.log(`${file}: ${(bytes.length / 1048576).toFixed(1)} MB`);
}
const queue = [
	...catalog.fonts.map(font => ({
		url: font.source,
		file: font.file,
		archiveEntry: font.archiveEntry
	})),
	...catalog.licenses
];
const failures = [];
await Promise.all(
	Array.from({ length: 3 }, async () => {
		while (queue.length) {
			const item = queue.shift();
			try {
				await download(item.url, item.file, item.archiveEntry);
			} catch (error) {
				failures.push(String(error));
			}
		}
	})
);
if (failures.length) throw Error(failures.join('\n'));
