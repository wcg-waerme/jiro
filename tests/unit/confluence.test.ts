import { afterEach, beforeEach, expect, test } from 'bun:test';
import { ConfluenceError, confluencePage, confluenceRequest } from '#lib/server/confluence.ts';
import { toPm } from '#lib/shared/jira/adf.ts';
import { maxBody } from '#lib/server/jira-read.ts';
import { readerTarget, confluencePageId } from '#lib/shared/jira/confluence.ts';

const site = 'https://demo.atlassian.net';
const cloud = '00000000-0000-0000-0000-000000000001';
const auth = 'Bearer synthetic';
const read = (input: unknown = { id: '42' }) => confluencePage(cloud, auth, input);
const paragraph = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const page = (content: object[]) => ({
	id: '42', status: 'current', title: 'Plan', authorId: 'private',
	body: {
		atlas_doc_format: { representation: 'atlas_doc_format', value: JSON.stringify({ type: 'doc', version: 1, content }) },
		view: { value: '<b>private</b>' }
	}
});

const original = globalThis.fetch;
let calls: Request[];
let reply: Response | undefined;
beforeEach(() => {
	calls = [];
	reply = undefined;
	globalThis.fetch = (async (url, init) => {
		calls.push(new Request(url, init));
		if (!reply) throw new TypeError('Private network failure');
		return reply;
	}) as typeof fetch;
});
afterEach(() => { globalThis.fetch = original; });

test('only same-site Confluence page links offer numeric page IDs', () => {
	const id = (url: string) => confluencePageId(new URL(url), site);
	expect(id(site + '/wiki/spaces/TEAM/pages/42/Plan?src=email#summary')).toBe('42');
	expect(id(site + '/wiki/pages/viewpage.action?pageId=42')).toBe('42');
	for (const url of [
		'https://other.atlassian.net/wiki/spaces/TEAM/pages/42', 'https://user@demo.atlassian.net/wiki/spaces/TEAM/pages/42',
		site + '/wiki/spaces/A/pages/0', site + '/wiki/spaces/A/pages/42/one/two', site + '/wiki/pages/viewpage.action?pageId=42&pageId=43',
		site + '/wiki/spaces/A/blog/42', site + '/wiki/pages/viewpage.action?pageId=42%2F'
	]) expect(id(url)).toBeUndefined();
});

test('preview returns only current page text and skips embedded documents, attributes, links and macros', async () => {
	reply = Response.json(page([
		{ type: 'heading', content: [{ type: 'text', text: 'Start', marks: [{ type: 'link', attrs: { href: 'private' } }] }] },
		{ type: 'bodiedExtension', content: [paragraph('private')] },
		{ type: 'paragraph', content: [{ type: 'mention', attrs: { text: 'private' } }, { type: 'inlineCard', attrs: { url: 'private' } }] },
		{ type: 'bulletList', content: [{ type: 'listItem', content: [paragraph('Next step')] }] }
	]));
	expect(await read()).toEqual({ id: '42', title: 'Plan', excerpt: 'Start\n\nNext step' });
	expect(calls).toHaveLength(1);
	expect(calls[0].url).toBe('https://api.atlassian.com/ex/confluence/' + cloud + '/wiki/api/v2/pages/42?body-format=atlas_doc_format');
	expect(calls[0].method).toBe('GET');
	expect(calls[0].headers.get('authorization')).toBe(auth);
	expect(calls[0].redirect).toBe('error');
	expect(calls[0].cache).toBe('no-store');
	reply = Response.json(page([paragraph('a'.repeat(1400))]));
	expect((await read()).excerpt).toBe('a'.repeat(1199) + '…');
});

test('preview never accepts a foreign target, alternate URL or extra parameters', async () => {
	for (const input of [{ id: '42', url: site }, { id: 42 }, { id: '../42' }, { id: '42?get-draft=true' }, null])
		await expect(read(input)).rejects.toThrow(TypeError);
	await expect(confluencePage('../foreign', auth, { id: '42' })).rejects.toThrow(ConfluenceError);
	expect(calls).toHaveLength(0);
});

test('preview rejects drafts, mismatched IDs, denied, oversized and non-ADF responses', async () => {
	for (const body of [{ ...page([]), status: 'draft' }, { ...page([]), id: '41' }, { ...page([]), body: { view: { value: 'private' } } },
		page([paragraph('a'.repeat(maxBody))])]) {
		reply = Response.json(body);
		await expect(read()).rejects.toThrow(ConfluenceError);
	}
	reply = new Response('<html>Private</html>');
	await expect(read()).rejects.toThrow(ConfluenceError);
	reply = Response.json(page([]), { status: 403 });
	await expect(read()).rejects.toMatchObject({ status: 403 });
});

const request = (input: Record<string, unknown>) => confluenceRequest(cloud, auth, input, site);
const entry = {
	...page([paragraph('private')]), spaceId: '4', parentId: '7', parentType: 'page',
	version: { createdAt: '2026-03-20T08:00:00.000Z', message: 'private' }
};
const metadata = { id: '42', title: 'Plan', spaceId: '4', updated: entry.version.createdAt, parentId: '7' };

test('directory returns only current page metadata, reuses only the cursor and keeps the selected filters', async () => {
	reply = Response.json({ results: [entry] }, {
		headers: { link: '</wiki/api/v2/pages?cursor=back>; rel="prev", </wiki/api/v2/pages?cursor=b%2B%2F%3D&limit=100>; rel="next"' }
	});
	const options = { list: true, spaceId: '4', title: ' Plan & QA #1+2 ' };
	expect(await request(options)).toEqual({ items: [metadata], next: 'b+/=' });
	reply = Response.json({ results: [], _links: { next: site + '/wiki/api/v2/pages?cursor=z' } });
	expect(await request({ ...options, cursor: 'b+/=' })).toEqual({ items: [], next: 'z' });
	expect(calls).toHaveLength(2);
	for (const [i, call] of calls.entries()) {
		const url = new URL(call.url);
		expect(url.origin + url.pathname).toBe('https://api.atlassian.com/ex/confluence/' + cloud + '/wiki/api/v2/pages');
		expect(Object.fromEntries(url.searchParams)).toEqual({
			title: 'Plan & QA #1+2', 'space-id': '4', limit: '25', sort: '-modified-date', status: 'current', ...(i && { cursor: 'b+/=' })
		});
		expect(call.redirect).toBe('error');
		expect(call.cache).toBe('no-store');
		expect(call.headers.get('authorization')).toBe(auth);
	}
});

test('hydration requests only specified documents and does not invent inaccessible results', async () => {
	reply = Response.json({ results: [entry] });
	expect(await request({ list: true, ids: ['42', '43'] })).toEqual({ items: [metadata] });
	expect(new URL(calls[0].url).searchParams.get('id')).toBe('42,43');
	reply = Response.json({ results: [entry] });
	await expect(request({ list: true, ids: ['43'] })).rejects.toThrow(ConfluenceError);
});

test('directory rejects untrusted or repeated pagination, wrong spaces, drafts and duplicate pages', async () => {
	for (const next of [
		'https://other.atlassian.net/wiki/api/v2/pages?cursor=c', '/wiki/api/v2/pages?cursor=a&cursor=b',
		'/wiki/api/v2/pages?cursor=a', '/wiki/api/v2/pages?limit=1', '/wiki/api/v2/users?cursor=b'
	]) {
		reply = Response.json({ results: [], _links: { next } });
		await expect(request({ list: true, cursor: 'a' })).rejects.toThrow(ConfluenceError);
	}
	for (const results of [[entry, entry], [{ ...entry, spaceId: '5' }], [{ ...entry, status: 'archived' }], [null]]) {
		reply = Response.json({ results });
		await expect(request({ list: true, spaceId: '4' })).rejects.toThrow(ConfluenceError);
	}
	expect(calls).toHaveLength(9);
});

test('reader and directory accept only the documented inputs', async () => {
	for (const options of [{ limit: 6 }, { title: '\n' }, { title: 'x'.repeat(256) }, { spaceId: 'TEAM' }, { url: site },
		{ ids: [] }, { ids: ['abc'] }, { ids: Array(26).fill('1') }, { cursor: 'a&other=1' }, { reader: true, id: '42' }])
		await expect(request({ list: true, ...options })).rejects.toThrow(TypeError);
	for (const id of ['../42', 42, '0', '42?get-draft=true']) await expect(request({ reader: true, id })).rejects.toThrow(TypeError);
	await expect(request({ reader: true, id: '42', site })).rejects.toThrow(TypeError);
	expect(calls).toHaveLength(0);
});

const reader = (content: object[]) => {
	reply = Response.json({ ...entry, ...page(content) });
	return request({ id: '42', reader: true });
};

test('reader keeps the shared rich-text subset, safely resolves wiki links and omits embedded private details', async () => {
	const heading = { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Start' }] };
	const table = { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableHeader', content: [paragraph('Date')] }] }] };
	const mark = (href: string) => ({ type: 'link', attrs: { href, title: 'private' } });
	const result = await reader([
		{ ...heading, attrs: { level: 2, localId: 'private' } },
		{ type: 'paragraph', content: [
			{ type: 'text', text: 'Read', marks: [{ type: 'strong' }, mark('/wiki/spaces/TEAM/pages/84')] },
			{ type: 'hardBreak' },
			{ type: 'text', text: 'No', marks: [mark('javascript:private')] },
			{ type: 'inlineCard', attrs: { url: 'https://user:private@example.org' } },
			{ type: 'mention', attrs: { id: 'private' } }
		] },
		table, { type: 'bodiedExtension', content: [paragraph('private')] },
		{ type: 'mediaSingle', content: [{ type: 'media', attrs: { id: 'private' } }] }
	]);
	const body = { type: 'doc', version: 1, content: [heading, {
		type: 'paragraph', content: [
			{ type: 'text', text: 'Read', marks: [{ type: 'strong' }, { type: 'link', attrs: { href: site + '/wiki/spaces/TEAM/pages/84' } }] },
			{ type: 'hardBreak' }, { type: 'text', text: 'No' }
		]
	}, table] };
	expect(result).toEqual({ ...metadata, partial: true, body });
	expect(toPm(body).content?.map(item => item.type)).toEqual(['heading', 'paragraph', 'table']);
});

test('reader reports partial content at its work budget and discards denied or malformed responses', async () => {
	const blocks = [paragraph('Visible')];
	expect(await reader(blocks)).toMatchObject({ partial: false });
	expect(await reader(Array(2600).fill(blocks[0]))).toMatchObject({ partial: true });
	for (const status of [403, 404, 429]) {
		reply = Response.json(entry, { status });
		await expect(request({ reader: true, id: '42' })).rejects.toMatchObject({ status });
	}
	reply = Response.json({ ...entry, body: { atlas_doc_format: { value: '{' } } });
	await expect(request({ reader: true, id: '42' })).rejects.toThrow(ConfluenceError);
});

test('the document reader leaves anchors, versions and comment destinations intact', () => {
	const site = 'https://demo.atlassian.net';
	const page = site + '/wiki/spaces/DOC/pages/84/Checklist';
	for (const suffix of ['#heading', '?src=mail#intro', '?focusedCommentId=42', '?pageVersion=3', '?pageId=12'])
		expect(readerTarget(new URL(page + suffix), site)).toBeUndefined();
	expect(readerTarget(new URL(page + '?src=mail'), site)).toBe('84');
	expect(readerTarget(new URL(site + '/wiki/pages/viewpage.action?pageId=84'), site)).toBe('84');
});
