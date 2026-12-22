import adapter from '@sveltejs/adapter-node';
import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

export default defineConfig({
	plugins: [
		tailwindcss(),
		sveltekit({
			compilerOptions: {
				// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
				runes: ({ filename }) =>
					filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			},
			adapter: adapter(),
			version: { pollInterval: 60_000 },
			// the service worker answers every route offline with the one page it kept as '/': relative paths (../_app)
			// would point a deeper route's at files that aren't there
			paths: { relative: false }
		})
	],
	optimizeDeps: {
		// pre-bundling breaks the URL of SQLite's WebAssembly file
		exclude: ['@sqlite.org/sqlite-wasm'],
		// found at start, not on the first page that imports them: found later, they reload the page mid-test (504)
		include: ['@nanostores/sql', '@nanostores/sql/wasm', '@nanostores/sql/wasm-worker']
	},
	// db-worker.ts imports SQLite as a module
	worker: { format: 'es' }
});
