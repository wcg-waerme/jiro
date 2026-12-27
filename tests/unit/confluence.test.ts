import { afterEach, beforeEach, expect, test } from 'bun:test';
import { ConfluenceError, confluencePage } from '#lib/server/confluence.ts';
import { maxBody } from '#lib/server/jira-read.ts';
import { confluencePageId } from '#lib/shared/jira/confluence.ts';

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
