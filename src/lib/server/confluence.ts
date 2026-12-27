import { pageId, type ConfluencePreview } from '#lib/shared/jira/confluence.ts';
import { boundedBody } from './jira-read.ts';

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export class ConfluenceError extends Error {
	constructor(readonly status: 403 | 404 | 429 | 502 = 502) {
		super('Confluence page unavailable.');
	}
}

const containers = new Set(['bulletList', 'orderedList', 'listItem', 'blockquote', 'panel', 'layoutSection', 'layoutColumn']);

// Descend only through known visible blocks. In particular a macro may contain
// another document as a parameter. Its contents and attributes stay server-side.
function excerpt(value: string) {
	const document: unknown = JSON.parse(value);
	if (!object(document) || document.type !== 'doc' || document.version !== 1 || !Array.isArray(document.content))
		throw new ConfluenceError();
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
	for (const node of document.content) visit(node, 0);
	const text = blocks.join('\n\n');
	return text.length > 1200 ? text.slice(0, 1199).replace(/[\ud800-\udbff]$/, '').trimEnd() + '…' : text;
}

function preview(body: unknown, id: string): ConfluencePreview {
	if (!object(body) || body.id !== id || body.status !== 'current' || typeof body.title !== 'string' ||
		!body.title.trim() || body.title.length > 1024 || /[\x00-\x1f\x7f]/.test(body.title) || !object(body.body))
		throw new ConfluenceError();
	const adf = body.body.atlas_doc_format;
	if (!object(adf) || typeof adf.value !== 'string' ||
		(adf.representation !== undefined && adf.representation !== 'atlas_doc_format')) throw new ConfluenceError();
	return { id, title: body.title.trim(), excerpt: excerpt(adf.value) };
}

export async function confluencePage(cloud: string, authorization: string, input: unknown): Promise<ConfluencePreview> {
	if (!object(input) || !pageId(input.id) || Object.keys(input).some(key => key !== 'id'))
		throw new TypeError('Invalid Confluence page.');
	if (!/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(cloud) || !/^Bearer [^\s\x00-\x1f]+$/.test(authorization))
		throw new ConfluenceError();
	const url = 'https://api.atlassian.com/ex/confluence/' + cloud + '/wiki/api/v2/pages/' + input.id + '?body-format=atlas_doc_format';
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
		return preview(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)), input.id);
	} catch (error) {
		throw error instanceof ConfluenceError ? error : new ConfluenceError();
	} finally {
		void response?.body?.cancel().catch(() => {});
	}
}
