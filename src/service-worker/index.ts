import { cachePolicy } from '../lib/shared/cache-policy.ts';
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

// A fetch started before sign-out or a scope change must not revive the discarded entry.
const retired = new Map<string, number>();
// Only a user who chose Reload asks a waiting worker to activate. Other tabs keep running.
self.addEventListener('message', (e) => {
	if (e.data?.type === 'JIRO_FORGET_SITE') retired.set(e.data.host, (retired.get(e.data.host) ?? 0) + 1);
	if (e.data?.type === 'JIRO_RECHECK_PRIVACY' && !e.data.legacyOnly) e.waitUntil(refreshPolicy());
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

// Shared media cannot reliably be attributed to a single account. On a reporting
// installation bypass the whole picture cache, including avatar CDNs.
let policy: ReturnType<typeof cachePolicy> | undefined;
function refreshPolicy(network?: Promise<Response>) {
	const request = cachePolicy(network?.then(response => response.clone())).then(async (decision) => {
		if (policy !== request) return 'unknown' as const;
		if (decision === 'unknown') policy = undefined;
		if (decision === 'minimize') await caches.delete(FILES);
		return decision;
	});
	policy = request;
	return request;
}

async function picture(req: Request) {
	const snapshot = policy ?? refreshPolicy();
	const url = new URL(req.url);
	const own = url.origin === location.origin;
	const host = own ? url.pathname.match(/^\/api\/jira\/([^/]+)\//)?.[1] : undefined;
	const generation = host && retired.get(host);
	const retiredSession = () => snapshot !== policy || (host && generation !== retired.get(host));
	const bypass = async () => ({ response: await fetch(req, { cache: 'no-store' }) });
	const attachment = own && /^\/api\/jira\/[^/]+\/api\/3\/attachment\/(content|thumbnail)\//.test(url.pathname);
	const decision = await snapshot;
	if (retiredSession()) return bypass();
	if (decision === 'minimize' && attachment) {
		// WebKit can forward a worker fetch with Sec-Fetch-Dest: empty. Preserve
		// the original image intent only for our own authenticated proxy.
		const headers = new Headers(req.headers);
		headers.set('X-Jiro-Content', 'images');
		return { response: await fetch(req, { cache: 'no-store', mode: 'same-origin', headers }) };
	}
	if (decision !== 'allow') return bypass();
	// A viewer retry bypasses both caches. A good replacement belongs under the original key.
	const retry = attachment && url.searchParams.has('jiro-retry');
	if (retry) url.searchParams.delete('jiro-retry');
	const cache = await caches.open(FILES).catch(() => null);
	const hit = await cache?.match(url.href).catch(() => undefined);
	const pictureBytes = (r: Response) => r.status === 200 && !r.headers.has('Content-Range') && /^image\//i.test(r.headers.get('Content-Type') ?? '');
	if (retiredSession()) return bypass();
	if (hit && !retry && (!attachment || pictureBytes(hit))) return { response: hit };
	if (hit) await cache?.delete(url.href).catch(() => {});
	const res = own
		? await fetch(req, retry || hit ? { cache: 'reload' } : {})
		: await fetch(new Request(req.url, { mode: 'cors', credentials: 'omit' })).catch(() => fetch(req));
	// Older workers also cached HTML login pages and JSON errors returned with status 200.
	if (!cache || !pictureBytes(res) || retiredSession()) return { response: res };
	// put() streams the body and can outlast the page's purge. Check again after
	// the write, and keep the worker alive for cleanup without delaying the image.
	const saving = cache.put(url.href, res.clone()).then(async () => {
		if (retiredSession()) await cache.delete(url.href);
		else if (++puts % PRUNE === 0) await prune(cache);
	}).catch(() => {});
	return { response: res, saving };
}

self.addEventListener('fetch', (e) => {
	const url = new URL(e.request.url);
	if (e.request.method !== 'GET') return;
	// The page requests the public decision on every startup and foreground check.
	// Use that same fresh network request for images. Never accept a client-supplied policy.
	if (e.request.mode === 'navigate') policy = undefined;
	if (url.origin === location.origin && url.pathname === '/api/privacy' && !url.search) {
		const network = fetch('/api/privacy', { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(4000) });
		e.waitUntil(refreshPolicy(network));
		return e.respondWith(network);
	}
	if (e.request.destination === 'image') {
		const image = picture(e.request);
		e.waitUntil(image.then((result) => result.saving));
		return e.respondWith(image.then((result) => result.response));
	}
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
