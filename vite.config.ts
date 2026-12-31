import { fileURLToPath, URL } from 'node:url';

import { defineConfig, loadEnv } from 'vite';
import vue from '@vitejs/plugin-vue';
import zipPack from 'vite-plugin-zip-pack';

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
	const env = loadEnv(mode, process.cwd(), 'VITE_');
	const rawBase = env.VITE_BASE_URL?.trim() || '/';
	const base = rawBase.endsWith('/') ? rawBase : `${rawBase}/`;
	const wasmBaseUrl = env.VITE_WASM_BASE_URL?.trim();
	const normalizedWasmBase = wasmBaseUrl
		? wasmBaseUrl.endsWith('/')
			? wasmBaseUrl
			: `${wasmBaseUrl}/`
		: '';

	const output = {
		assetFileNames(assetInfo: { names?: string[] }) {
			const name = assetInfo.names?.[0] ?? '';
			if (/^mupdf-wasm.*\.wasm$/i.test(name)) {
				return 'wasm/[name]-[hash][extname]';
			}
			return 'assets/[name]-[hash][extname]';
		}
	};

	return {
		base,
		worker: {
			format: 'es',
			rollupOptions: { output }
		},
		plugins: [
			vue(),
			zipPack({
				inDir: 'dist',
				outDir: 'dist-zip',
				outFileName: 'dist.zip',
				filter(_fileName, filePath, isDirectory) {
					const relative = filePath.replace(/\\/g, '/').replace(/^dist\//, '');
					if (relative === 'assets' || relative.startsWith('assets/')) return true;
					return !isDirectory && (relative === 'index.html' || relative === 'favicon.svg');
				}
			})
		],
		resolve: {
			alias: {
				'@': fileURLToPath(new URL('./src', import.meta.url))
			}
		},
		build: {
			rollupOptions: { output }
		},
		experimental: normalizedWasmBase
			? {
					renderBuiltUrl(filename, { type }) {
						if (type === 'asset' && filename.startsWith('wasm/')) {
							return `${normalizedWasmBase}${filename.slice('wasm/'.length)}`;
						}
						return { relative: true };
					}
				}
			: undefined,
		server: {
			open: true,
			host: '0.0.0.0'
		}
	};
});
