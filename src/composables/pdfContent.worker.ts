import { changeText, inspectPage, writePlacements, type TextChange } from './pdfContent';
import type { ExportPlacement } from './placements';

let fontBytes: Uint8Array | undefined;
self.onmessage = async (
	event: MessageEvent<{
		id: number;
		type: string;
		data: Uint8Array;
		page: number;
		change?: TextChange;
		fields?: ExportPlacement[];
		fontUrl: string;
	}>
) => {
	const { id, type, data, page, change, fontUrl } = event.data;
	try {
		if (type === 'inspect') {
			self.postMessage({ id, result: inspectPage(data, page) });
		} else {
			if (!fontBytes) {
				const response = await fetch(fontUrl);
				if (!response.ok) throw new Error('中文字体加载失败，请重试。');
				fontBytes = new Uint8Array(await response.arrayBuffer());
			}
			self.postMessage({
				id,
				result:
					type === 'placements'
						? writePlacements(data, event.data.fields!, fontBytes)
						: changeText(data, page, change!, fontBytes)
			});
		}
	} catch (cause) {
		self.postMessage({ id, error: cause instanceof Error ? cause.message : String(cause) });
	}
};
