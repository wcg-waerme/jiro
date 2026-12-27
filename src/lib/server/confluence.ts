import { pageId, type ConfluencePreview, type DocumentDetail, type DocumentPage, type DocumentSummary } from '#lib/shared/jira/confluence.ts';
import { documentBody } from './confluence-reader.ts';
import { boundedBody } from './jira-read.ts';

type Fields = Record<string, unknown>;
const object = (v: unknown): v is Fields => !!v && typeof v === 'object' && !Array.isArray(v);
const only = (input: Fields, keys: string[]) => Object.keys(input).every(key => keys.includes(key));
const validTitle = (v: unknown): v is string =>
	typeof v === 'string' && !!v.trim() && v.length <= 1024 && !/[\x00-\x1f\x7f]/.test(v);
const cursor = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9._~+\/=-]{1,2048}$/.test(v);
const limit = 25;

export class ConfluenceError extends Error {
	constructor(readonly status: 403 | 404 | 429 | 502 = 502) {
		super('Document unavailable.');
	}
}

const containers = new Set(['bulletList', 'orderedList', 'listItem', 'blockquote', 'panel', 'layoutSection', 'layoutColumn']);

// Descend only through known visible blocks. In particular a macro may contain
// another document as a parameter. Its contents and attributes stay server-side.
function excerpt(content: unknown[]) {
	const blocks: string[] = [];
	let length = 0;
	function visit(node: unknown, depth: number) {
		if (length >= 1200 || depth > 16 || !object(node) || !Array.isArray(node.content)) return;
		if (node.type === 'paragraph' || node.type === 'heading') {
			const text = node.content.map(part => {
				if (!object(part)) return '';
				if (part.type === 'hardBreak') return '\n';
				return part.type === 'text' && typeof part.text === 'string' ? part.text : '';
			}).join('').replace(/[\x00-\x09\x0b-\x1f\x7f]/g, ' ').trim();
			if (text) {
				blocks.push(text);
				length += text.length + 2;
			}
		} else if (typeof node.type === 'string' && containers.has(node.type)) {
			for (const child of node.content) visit(child, depth + 1);
		}
	}
	for (const node of content) visit(node, 0);
	const text = blocks.join('\n\n');
	return text.length > 1200 ? text.slice(0, 1199).replace(/[\ud800-\udbff]$/, '').trimEnd() + '…' : text;
}

async function request(cloud: string, authorization: string, suffix: string) {
	if (!/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(cloud) || !/^Bearer [^\s\x00-\x1f]+$/.test(authorization))
		throw new ConfluenceError();
	const url = 'https://api.atlassian.com/ex/confluence/' + cloud + '/wiki/api/v2/pages' + suffix;
	let response: Response | undefined;
	try {
		response = await fetch(url, {
			method: 'GET', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10_000),
			headers: { Authorization: authorization, Accept: 'application/json' }
		});
		if (response.redirected) throw new ConfluenceError();
		if (response.status === 401 || response.status === 403) throw new ConfluenceError(403);
		if (response.status === 404 || response.status === 429) throw new ConfluenceError(response.status);
		if (response.status !== 200) throw new ConfluenceError();
		const bytes = await boundedBody(response);
		if (!bytes) throw new ConfluenceError();
		const body: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
		if (!object(body)) throw new ConfluenceError();
		return { body, link: response.headers.get('link') };
	} catch (error) {
		throw error instanceof ConfluenceError ? error : new ConfluenceError();
	} finally {
		void response?.body?.cancel().catch(() => {});
	}
}

function summary(page: unknown): DocumentSummary {
	if (!object(page) || !pageId(page.id) || !pageId(page.spaceId) || !validTitle(page.title) || page.status !== 'current')
		throw new ConfluenceError();
	const result: DocumentSummary = { id: page.id, spaceId: page.spaceId, title: page.title.trim() };
	if (page.parentType === 'page' && pageId(page.parentId) && page.parentId !== page.id) result.parentId = page.parentId;
	const updated = object(page.version) && page.version.createdAt;
	if (typeof updated === 'string' && Number.isFinite(Date.parse(updated))) result.updated = new Date(updated).toISOString();
	return result;
}

async function content(cloud: string, authorization: string, id: string) {
	const { body } = await request(cloud, authorization, '/' + id + '?body-format=atlas_doc_format');
	if (body.id !== id || body.status !== 'current' || !validTitle(body.title) || !object(body.body)) throw new ConfluenceError();
	const adf = body.body.atlas_doc_format;
	if (!object(adf) || typeof adf.value !== 'string' ||
		(adf.representation !== undefined && adf.representation !== 'atlas_doc_format')) throw new ConfluenceError();
	let doc: unknown;
	try { doc = JSON.parse(adf.value); } catch { throw new ConfluenceError(); }
	if (!object(doc) || doc.type !== 'doc' || doc.version !== 1 || !Array.isArray(doc.content)) throw new ConfluenceError();
	return { body, title: body.title.trim(), nodes: doc.content };
}

export async function confluencePage(cloud: string, authorization: string, input: unknown): Promise<ConfluencePreview> {
	if (!object(input) || !pageId(input.id) || !only(input, ['id'])) throw new TypeError('Invalid document preview.');
	const { title, nodes } = await content(cloud, authorization, input.id);
	return { id: input.id, title, excerpt: excerpt(nodes) };
}

// Pagination may come from the Link header or the body. Never use a provider
// link as a fetch destination, nor copy other parameters into the next request.
function nextCursor(link: string | null, body: Fields, site: string, cloud: string, previous: unknown) {
	const raw = link?.match(/<([^<>]+)>\s*;\s*rel\s*=\s*"?next"?(?:\s*[,;]|$)/i)?.[1] ??
		(object(body._links) ? body._links.next : undefined);
	if (raw == null || raw === '') return;
	const path = '/wiki/api/v2/pages';
	if (typeof raw !== 'string' || !URL.canParse(raw, site + path)) throw new ConfluenceError();
	const url = new URL(raw, site + path);
	if (url.username || url.password || url.protocol !== 'https:' ||
		!(url.origin === site && url.pathname === path ||
			url.origin === 'https://api.atlassian.com' && url.pathname === '/ex/confluence/' + cloud + path)) throw new ConfluenceError();
	const values = url.searchParams.getAll('cursor');
	if (values.length !== 1 || !cursor(values[0]) || values[0] === previous) throw new ConfluenceError();
	return values[0];
}

async function directory(cloud: string, authorization: string, input: Fields, site: string): Promise<DocumentPage> {
	const { title, spaceId, ids } = input;
	if (!only(input, ['list', 'cursor', 'title', 'spaceId', 'ids']) ||
		title !== undefined && (!validTitle(title) || title.length > 255) ||
		spaceId !== undefined && !pageId(spaceId) || input.cursor !== undefined && !cursor(input.cursor) ||
		ids !== undefined && (!Array.isArray(ids) || !ids.length || ids.length > limit || !ids.every(pageId)))
		throw new TypeError('Invalid document request.');
	const params = new URLSearchParams({ status: 'current', sort: '-modified-date', limit: String(limit) });
	if (spaceId) params.set('space-id', spaceId);
	if (ids) params.set('id', ids.join(','));
	if (title) params.set('title', title.trim());
	if (input.cursor) params.set('cursor', input.cursor);
	const { body, link } = await request(cloud, authorization, '?' + params);
	if (!Array.isArray(body.results) || body.results.length > limit) throw new ConfluenceError();
	const items = body.results.map(summary);
	if (new Set(items.map(item => item.id)).size !== items.length ||
		items.some(item => spaceId && item.spaceId !== spaceId || ids && !ids.includes(item.id))) throw new ConfluenceError();
	const next = nextCursor(link, body, site, cloud, input.cursor);
	return next ? { items, next } : { items };
}

export async function confluenceRequest(cloud: string, authorization: string, input: Fields, site: string):
	Promise<ConfluencePreview | DocumentDetail | DocumentPage> {
	if (input.list === true) return directory(cloud, authorization, input, site);
	if (input.reader === true && pageId(input.id) && only(input, ['reader', 'id'])) {
		const { body, nodes } = await content(cloud, authorization, input.id);
		return { ...summary(body), ...documentBody(nodes, site) };
	}
	return confluencePage(cloud, authorization, input);
}
