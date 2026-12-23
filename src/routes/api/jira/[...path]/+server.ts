import { minimizeData } from '#lib/server/minimization.ts';
import { json } from '@sveltejs/kit';
import { JIRO_HOSTS, JIRO_READONLY } from '$app/env/private';
import { inert, reach } from '#lib/server/guard.ts';
import { authorization, read } from '#lib/server/session.ts';
import { chartRead } from '#lib/shared/jira/sprint-chart.ts';
import { health, inspectChart } from '#lib/server/chart-health.ts';
import { credentials } from '#lib/server/oauth.ts';
import { redirectedMediaId } from '#lib/shared/jira/adf.ts';
import type { RequestHandler } from './$types';
import { jiraCache } from '#lib/server/jira-cache.ts';
import { searchPath } from '#lib/server/jira-read.ts';

/**
 * /api/jira/<host>/<path> → <site>/rest/<path> with that site's credentials. Browsers can't call Jira themselves (no
 * CORS). The site is one signed in to, never any the caller names. The host is in the URL,
 * not a header: an <img> sends no headers, and two sites' pictures under one URL would mix in the caches.
 */
const proxy: RequestHandler = async ({ params: p, url, request, cookies }) => {
	const [host, ...rest] = p.path.split('/');
	const params = { path: rest.join('/') };
	const s = await read(cookies, host);
	if (!s) return json({ error: 'Not signed in' }, { status: 401 });
	// The cookie is shared across tabs. A background tab must never replay its writes as a newer login.
	// Plain GETs without a header are also used by image, file and video elements.
	const expected = request.headers.get('X-Jiro-Session');
	if ((request.method !== 'GET' || expected) && (expected ?? undefined) !== s.sessionId)
		return json({ error: 'Session changed. Sign in again.' }, { status: 401 });
	// JIRO_READONLY=1 (.env in development, against a real Jira): nothing but reads reaches it
	if (JIRO_READONLY && request.method !== 'GET' && !searchPath.test(params.path)) {
		return json({ error: 'Read-only (JIRO_READONLY): nothing was sent to Jira' }, { status: 403 });
	}
	// bytes as they came: JSON, or an attachment's multipart form
	const body = request.method === 'GET' ? undefined : await request.arrayBuffer();
	const chart = chartRead(request.method, params.path, url.searchParams);
	if (params.path.startsWith('greenhopper/') && !chart)
		return json({ error: 'Invalid chart request' }, { status: 400 });
	const auth = s.oauth ? 'oauth' : 'token';
	const sprintIssues = request.method === 'GET' && /^software\/1\.0\/board\/[1-9]\d*\/sprint\/[1-9]\d*\/issue$/.test(params.path);
	try {
		if (s.oauth && !chart && !sprintIssues && (!/^(api\/[23]|agile\/1\.0|servicedeskapi)\//.test(params.path) ||
			/(^|\/)\.{1,2}(\/|$)|[\\%?#\u0000-\u001f]/.test(params.path)))
			return json({ error: 'Invalid Jira path' }, { status: 400 });
		const grant = s.oauth ? await credentials(s) : null;
		if (s.oauth && !grant) return json({ error: 'Sign in again' }, { status: 401 });
		const file = s.kind === 'cloud' && request.method === 'GET' && /^api\/3\/attachment\/(content|thumbnail)\/\d+$/.exec(params.path);
		const media = file && file[1] === 'content' && request.headers.get('X-Jiro-Media-Id') === '1' && request.headers.get('Range') === 'bytes=0-0';
		// Serve the file directly from the signed-in Jira site. ADF lookup alone
		// requests a redirect, and never makes a request to the signed destination.
		const asked = new URL(`${grant?.base ?? s.site}/rest/${params.path}${url.search}`);
		if (file) {
			asked.searchParams.delete('jiro-retry');
			asked.searchParams.set('redirect', media ? 'true' : 'false');
			if (file[1] === 'thumbnail') asked.searchParams.set('fallbackToDefault', 'false');
		}
		const send = async (validator?: string, listUrl?: string) => (await reach(listUrl ?? asked.href, {
			method: listUrl ? 'GET' : request.method,
			redirect: chart || media || grant ? 'manual' : 'follow',
			headers: {
				...(validator ? { 'If-None-Match': validator } : {}),
				Authorization: grant?.authorization ?? authorization(s),
				Accept: file ? '*/*' : request.headers.get('Accept') ?? 'application/json',
				...(file ? { 'Accept-Encoding': 'identity' } : {}),
				// The one-byte range identifies the internal probe. Upstream it can elicit a
				// partial file without a Location header. Preserve ranges for actual media seeks.
				...(!media && request.headers.has('Range') ? { Range: request.headers.get('Range')! } : {}),
				...(!listUrl && body?.byteLength ? { 'Content-Type': request.headers.get('Content-Type') ?? 'application/json' } : {}),
				// JSM's temporary file endpoint requires explicit opt-in on some sites.
				...(/^servicedeskapi\/servicedesk\/\d+\/attachTemporaryFile$/.test(params.path) && request.method === 'POST'
					? { 'X-ExperimentalApi': 'opt-in' } : {}),
				// Jira's XSRF check refuses API writes without it
				'X-Atlassian-Token': 'no-check'
			},
			body: listUrl ? undefined : body
		}, grant ? 'api.atlassian.com' : JIRO_HOSTS)).res;
		const res = await jiraCache.run({ request, path: params.path, url: asked.href, body, auth: grant?.access }, send);
		if (chart && (await inspectChart(chart, auth, res)) === false) {
			void res.body?.cancel().catch(() => {});
			return json({ error: 'Sprint history is unavailable' }, { status: 502 });
		}
		if (media) {
			void res.body?.cancel().catch(() => {});
			const id = [301, 302, 303, 307, 308].includes(res.status) && redirectedMediaId(res.headers.get('Location'));
			const headers = new Headers({ 'Cache-Control': 'no-store' });
			if (id) headers.set('X-Jiro-Media-Id', id);
			return new Response(null, { status: res.status >= 400 ? res.status : 204, headers });
		}
		const type = res.headers.get('Content-Type') ?? 'application/json';
		const headers = new Headers({
			'Content-Type': type,
			// Jira preferences are account data even when returned as plain text.
			'Cache-Control': !minimizeData() && !file && !chart && res.ok && !type.includes('json') && !params.path.endsWith('/mypreferences') ? 'private, max-age=86400' : 'no-store',
			// an attachment opens under Jiro's address: an HTML or SVG one must run nothing here
			...inert(type)
		});
		for (const h of ['Content-Length', 'Content-Range', 'Accept-Ranges', 'Retry-After']) if (res.headers.has(h)) headers.set(h, res.headers.get(h)!);
		// Node fetch decompresses a response but retains its original wire length.
		if (res.headers.has('Content-Encoding')) headers.delete('Content-Length');
		if (file) headers.set('Vary', 'X-Jiro-Media-Id');
		return new Response(res.body, { status: res.status, headers });
	} catch {
		if (chart) health(chart, auth, 'network');
		return json({ error: `Can’t reach ${s.site}` }, { status: 502 });
	}
};

export const GET = proxy;
export const POST = proxy;
export const PUT = proxy;
export const DELETE = proxy;
