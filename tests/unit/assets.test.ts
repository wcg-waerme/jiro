import { afterEach, beforeEach, expect, test } from 'bun:test';
import { AssetsError, assetsPage } from '#lib/server/assets.ts';
import { maxBody } from '#lib/server/jira-read.ts';
import { assetsOf, attachAssets } from '#lib/shared/jira/assets.ts';
import type { Issue } from '#lib/shared/jira/api.ts';

const cloud = '00000000-0000-0000-0000-000000000001';
const workspaceId = '00000000-0000-0000-0000-000000000002';
const site = 'https://api.atlassian.com/ex/jira/' + cloud;
const discovery = site + '/rest/servicedeskapi/assets/workspace';
const base = site + '/jsm/assets/workspace/' + workspaceId + '/v1/object/';
const workspace = { values: [{ workspaceId }], isLastPage: true };
const row = {
	id: '88', globalId: workspaceId + ':88', workspaceId, objectKey: 'IT-88', label: 'Screen',
	objectType: { name: 'Monitor', displayName: 'Display', objectSchemaId: '4', workspaceId },
	avatar: { mediaClientConfig: { mediaJwtToken: 'private' } }, attributes: [{ value: 'private' }]
};
const item = { id: '88', key: 'IT-88', label: 'Screen', type: 'Display', schemaId: '4' };
const page = { values: [row], isLast: true, startAt: 0 };
const auth = 'Bearer synthetic';
const read = (input: unknown = { query: 'screen' }) => assetsPage(cloud, auth, input);

let original: typeof fetch;
let calls: Request[];
let replies: Response[];
beforeEach(() => {
	original = globalThis.fetch;
	calls = [];
	replies = [];
	globalThis.fetch = (async (url, init) => {
		calls.push(new Request(url, init));
		const response = replies.shift();
		if (!response) throw new TypeError('Private network failure');
		return response;
	}) as typeof fetch;
});
afterEach(() => { globalThis.fetch = original; });

test('Assets rediscovers the grant workspace on each page and submits only fixed, quoted AQL', async () => {
	const query = '  15" Bildschirm  ';
	replies.push(
		Response.json(workspace), Response.json({ ...page, isLast: 'false' }),
		Response.json(workspace), Response.json({ values: [], startAt: 1, isLast: true })
	);
	const first = await read({ query });
	expect(first).toEqual({ items: [item], next: 1 });
	expect(await read({ query, startAt: first.next })).toEqual({ items: [] });
	expect(calls.map(r => [r.method, r.url])).toEqual([
		['GET', discovery], ['POST', base + 'aql?startAt=0&maxResults=25&includeAttributes=false'],
		['GET', discovery], ['POST', base + 'aql?startAt=1&maxResults=25&includeAttributes=false']
	]);
	for (const request of calls) {
		expect(request.cache).toBe('no-store');
		expect(request.redirect).toBe('error');
		expect(request.headers.get('authorization')).toBe(auth);
		if (request.method === 'POST') expect(await request.json()).toEqual({
			qlQuery: 'Name LIKE "15\\" Bildschirm" OR Key = "15\\" Bildschirm"'
		});
	}
});

test('Assets returns only the selected object with safe detail fields', async () => {
	const created = '2026-03-04T06:24:11.000Z';
	const updated = '2026-05-07T06:24:11.000Z';
	replies.push(Response.json(workspace), Response.json({ ...row, created, updated }));
	expect(await read({ id: row.id })).toEqual({ items: [{ ...item, created, updated }] });
	expect(calls.map(r => [r.method, r.url])).toEqual([['GET', discovery], ['GET', base + '88']]);
	for (const body of [row, { ...row, id: '89', globalId: workspaceId + ':89', created: 'bad' }]) {
		replies.push(Response.json(workspace), Response.json(body));
		await expect(read({ id: '89' })).rejects.toThrow(AssetsError);
	}
});

test('issue links are transient and cannot select a different workspace for the same object ID', async () => {
	const issue = {} as Issue;
	const ref = { workspaceId, objectId: row.id, id: row.globalId };
	let valid = true;
	attachAssets(issue, {
		fields: {
			customfield_1: [ref, ref, { ...ref, objectId: '4' }, { ...ref, id: 'foreign' }],
			customfield_2: [{ ...ref, objectId: '2', id: workspaceId + ':2' }]
		},
		schema: { customfield_2: { custom: 'unrelated' } }
	}, () => valid);
	expect(assetsOf(issue)).toEqual([{ workspaceId, id: row.id }]);
	expect(assetsOf(structuredClone(issue))).toEqual([]);
	replies.push(Response.json(workspace), Response.json(row), Response.json(workspace));
	expect((await read(assetsOf(issue)[0])).items[0]).toMatchObject(item);
	await expect(read({ workspaceId: cloud, id: row.id })).rejects.toMatchObject({ status: 404 });
	expect(calls.map(r => r.url)).toEqual([discovery, base + '88', discovery]);
	valid = false;
	expect(assetsOf(issue)).toEqual([]);
});

test('Assets refuses arbitrary paths, AQL, credentials and malformed paging before contacting Atlassian', async () => {
	for (const input of [
		null, {}, { query: '  ' }, { query: 'x' }, { query: 'x'.repeat(101) }, { query: 'a\nb' },
		{ query: 'x" OR Key != "y' }, { query: 'a\\"' }, { query: '$' + '{placeholder}' },
		{ query: 'ok', workspaceId }, { query: 'ok', url: site }, { qlQuery: 'Name LIKE "ok"' },
		{ query: 'ok', id: '88' }, { id: '../1' }, { id: 1 }, { id: '0' }, { id: '88', startAt: 0 },
		...[-1, 0.1, false, '2', null, 2 ** 31].map(startAt => ({ query: 'ok', startAt }))
	]) await expect(read(input)).rejects.toThrow(TypeError);
	await expect(assetsPage('../site', auth, { id: '88' })).rejects.toThrow(AssetsError);
	await expect(assetsPage(cloud, 'Basic other', { id: '88' })).rejects.toThrow(AssetsError);
	expect(calls).toHaveLength(0);
});

test('Assets refuses ambiguous, missing or malformed workspaces before object access', async () => {
	for (const body of [
		{ ...workspace, isLastPage: false }, { ...workspace, values: [{ workspaceId }, { workspaceId: cloud }] },
		{ ...workspace, values: [{ workspaceId: '../other' }] }, { values: [] }
	]) {
		replies.push(Response.json(body));
		await expect(read()).rejects.toMatchObject({ status: 502 });
	}
	replies.push(Response.json({ ...workspace, values: [] }));
	await expect(read()).rejects.toMatchObject({ status: 404 });
	expect(calls.map(r => r.url)).toEqual(Array(5).fill(discovery));
});

test('Assets rejects foreign or malformed objects and inconsistent pages in full', async () => {
	for (const change of [
		{ startAt: 25 }, { isLast: null }, { values: [], isLast: false }, { values: [row, row] },
		{ values: Array(26).fill(row) }, { values: [{ ...row, workspaceId: cloud }] },
		{ values: [{ ...row, globalId: cloud + ':88' }] }, { values: [row, { ...row, label: '' }] },
		{ values: [{ ...row, objectType: { ...row.objectType, workspaceId: cloud } }] }
	]) {
		replies.push(Response.json(workspace), Response.json({ ...page, ...change }));
		await expect(read()).rejects.toMatchObject({ status: 502 });
	}
});

test('Assets preserves denial and throttling while hiding provider content and network errors', async () => {
	for (const status of [401, 403, 404, 429, 500]) {
		replies.push(Response.json(workspace), new Response('private', { status }));
		await expect(read()).rejects.toMatchObject({
			message: 'Assets unavailable.', status: status === 401 ? 403 : status === 500 ? 502 : status
		});
	}
	replies.push(
		Response.redirect('https://other.invalid'), new Response('not JSON'),
		Response.json({ text: 'x'.repeat(maxBody) }), new Response('{', { headers: { 'Content-Type': 'application/json' } })
	);
	for (let i = 0; i < 5; i++)
		await expect(read()).rejects.toMatchObject({ message: 'Assets unavailable.', status: 502 });
	expect(calls).toHaveLength(15);
});
