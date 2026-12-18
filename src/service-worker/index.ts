// The app's own files from the cache, so it opens offline and at once; and every picture shown (avatars, icons,
// attachments), kept for good. Jira's data is SQLite's (db.ts), never cached here.
import { self } from '$app/service-worker';
import { version } from '$app/env';
import { immutable, assets } from '$app/manifest';
import { resolve } from '$app/paths';

const CACHE = `jiro-${version}`;
// not per version: a deploy keeps the pictures; signing out drops them (app.model.ts)
const FILES = 'jiro-files';
const ASSETS = [...immutable.map((a) => resolve(a.path)), ...assets.map((a) => resolve(a.path))];

// the page too (every route is the same shell, kept as '/'): else the first start offline, or the first after a deploy,
// has none until a page loaded under this worker. Without it the install still goes on: the worker keeps it on navigating
self.addEventListener('install', (e) =>
	e.waitUntil(caches.open(CACHE).then((c) => Promise.all([c.addAll(ASSETS), c.add(new Request('/', { cache: 'reload' })).catch(() => {})])))
);

// Only a user who chose Reload asks a waiting worker to activate. Other tabs keep running.
self.addEventListener('message', (e) => {
	if (e.data?.type === 'JIRO_ACTIVATE') e.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (e) =>
	e.waitUntil(caches.keys().then((keys) => {
		// Keep the previous shell's lazy chunks for tabs that chose Later.
		const older = keys.filter((k) => /^jiro-[0-9]+$/.test(k) && k !== CACHE);
		return Promise.all(older.slice(0, -1).map((k) => caches.delete(k)));
	}))
);

/**
 * A picture never changes under its URL (an attachment's id, an avatar's): the kept one, else the network's, kept.
 * Another site's (an avatar CDN) is kept only when it answers CORS: an opaque answer can't be checked for an error,
 * and Chrome counts megabytes of quota for each.
 * At most KEEP of them: past that the first kept go, every PRUNE pictures put (a cache lists its entries oldest first).
 * ponytail: oldest put, not least used; a hit doesn't make one young again. Track use if often-shown ones get dropped
 */
const KEEP = 3000;
const PRUNE = 50;
let puts = 0;

async function prune(cache: Cache) {
	const keys = await cache.keys();
	await Promise.all(keys.slice(0, Math.max(0, keys.length - KEEP)).map((k) => cache.delete(k)));
}

async function picture(req: Request) {
	const cache = await caches.open(FILES);
	const hit = await cache.match(req.url);
	if (hit) return hit;
	const own = new URL(req.url).origin === location.origin;
	const res = (await fetch(own ? req : new Request(req.url, { mode: 'cors', credentials: 'omit' })).catch(() => null)) ?? (await fetch(req));
	if (res.ok && res.type !== 'opaque') void cache.put(req.url, res.clone()).then(() => ++puts % PRUNE || prune(cache));
	return res;
}

self.addEventListener('fetch', (e) => {
	const url = new URL(e.request.url);
	if (e.request.method !== 'GET') return;
	if (e.request.destination === 'image') return e.respondWith(picture(e.request));
	if (url.origin !== location.origin || url.pathname.startsWith('/api/') || url.pathname === '/_app/version.json') return;
	e.respondWith(
		(async () => {
			const cache = await caches.open(CACHE);
			if (ASSETS.includes(url.pathname)) {
				const hit = await cache.match(url.pathname);
				if (hit) return hit;
			} else if (url.pathname.startsWith('/_app/immutable/')) {
				const previous = await caches.match(e.request);
				if (previous) return previous;
			}
			// the page itself: the network's when there is one (a deploy's new shell), else the last one seen
			try {
				const res = await fetch(e.request);
				if (res.ok) void cache.put(e.request.mode === 'navigate' ? '/' : e.request, res.clone());
				return res;
			} catch (err) {
				const hit = await cache.match(e.request.mode === 'navigate' ? '/' : e.request);
				if (hit) return hit;
				throw err;
			}
		})()
	);
});
