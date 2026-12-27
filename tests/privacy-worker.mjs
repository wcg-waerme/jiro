// Exercise the actual production bundle with deterministic, out-of-order network replies.
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const code = readFileSync('build/client/service-worker.js', 'utf8');
function worker() {
	const handlers = {};
	const pending = [];
	const files = new Map();
	const location = new URL('https://app.example.org/service-worker.js');
	const cache = {
		match: async key => files.get(key),
		put: async (key, response) => files.set(key, response),
		delete: async key => files.delete(key)
	};
	const writes = [];
	const self = {
		location, URL, AbortSignal, Request, Response,
		addEventListener: (type, fn) => handlers[type] = fn,
		caches: { open: async () => cache, delete: async name => { if (name === 'jiro-files') files.clear(); } },
		fetch: (req, init) => {
			if (req === '/api/privacy') return new Promise(resolve => pending.push(resolve));
			writes.push(init?.cache);
			return new Response('synthetic', { headers: { 'Content-Type': 'image/png' } });
		}
	};
	runInNewContext(code, Object.assign(self, { self }));
	const image = () => {
		const work = [];
		handlers.fetch({ request: { method: 'GET', destination: 'image', url: location.origin + '/avatar' },
			waitUntil: p => work.push(p), respondWith: p => work.push(p) });
		return Promise.all(work);
	};
	const refresh = () => {
		let work;
		handlers.message({ data: { type: 'JIRO_RECHECK_PRIVACY' }, waitUntil: p => work = p });
		return work;
	};
	return { image, refresh, pending, files, writes };
}

for (const stale of [false, null, true]) test('late policy ' + stale + ' cannot supersede a newer decision', async () => {
	const { image, refresh, pending, files, writes } = worker();
	files.set('old', new Response('old'));
	const first = image();
	const second = refresh();
	assert.equal(pending.length, 2);
	const minimize = stale !== true;
	pending[1](Response.json({ minimize }));
	await second;
	pending[0](Response.json({ minimize: stale }));
	await first;
	assert.deepEqual(writes, ['no-store']);
	assert.equal(files.size, minimize ? 0 : 1);
	const next = image();
	assert.equal(pending.length, 2);
	await next;
	assert.equal(files.size, minimize ? 0 : 2);
});
