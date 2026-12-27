import { afterEach, beforeEach, expect, test } from 'bun:test';
import { AssetsError, assetsPage, assetTickets } from '#lib/server/assets.ts';
import { maxBody } from '#lib/server/jira-read.ts';
import { assetsOf, attachAssets, objectFieldIds } from '#lib/shared/jira/assets.ts';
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
const item = { id: '88', workspaceId, key: 'IT-88', label: 'Screen', type: 'Display', schemaId: '4' };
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

test('inventory browse is a paged, attribute-free query under the current grant', async () => {
	replies.push(Response.json(workspace), Response.json({ ...page, startAt: 25, isLast: false }));
	expect(await read({ browse: true, startAt: 25 })).toEqual({ items: [item], next: 26 });
	expect(calls[1].url).toBe(base + 'aql?startAt=25&maxResults=25&includeAttributes=false');
	expect(await calls[1].json()).toEqual({ qlQuery: 'Key IS NOT EMPTY' });
});

const anchor = { anchor: '88', workspaceId, direction: 'inbound' };
test('object edges point from the source to the target, including on later pages', async () => {
	for (const [direction, fromCandidate] of [['inbound', 'outbound'], ['outbound', 'inbound']]) {
		calls = [];
		const neighbor = { ...row, id: '9', globalId: workspaceId + ':9' };
		replies.push(Response.json(workspace), Response.json(row), Response.json({ ...page, startAt: 25, values: [neighbor] }));
		expect(await read({ ...anchor, direction, startAt: 25 })).toEqual({ items: [{ ...item, id: '9' }] });
		expect(calls.map(r => r.url)).toEqual([discovery, base + '88', base + 'aql?startAt=25&maxResults=25&includeAttributes=false']);
		expect(await calls[2].json()).toEqual({ qlQuery: 'object HAVING ' + fromCandidate + 'References(objectId = 88)' });
	}
});

test('access to a neighbor cannot reveal relationships of an unavailable or mismatched anchor', async () => {
	replies.push(Response.json(workspace));
	await expect(read({ ...anchor, workspaceId: cloud })).rejects.toMatchObject({ status: 404 });
	for (const status of [403, 404]) {
		replies.push(Response.json(workspace), new Response('private', { status }));
		await expect(read(anchor)).rejects.toMatchObject({ status });
	}
	replies.push(Response.json(workspace), Response.json({ ...row, id: '22', globalId: workspaceId + ':22' }));
	await expect(read(anchor)).rejects.toMatchObject({ status: 502 });
	replies.push(Response.json(workspace), Response.json(row));
	await expect(assetsPage(cloud, auth, anchor, () => replies.length > 0)).rejects.toMatchObject({ status: 403 });
	expect(calls.some(r => r.method === 'POST')).toBe(false);
});

test('object fields include empty typed fields only while this issue is current', () => {
	const issue = {} as Issue;
	const cmdb = { custom: 'com.atlassian.jira.plugins.cmdb:cmdb-object-cftype' };
	let valid = true;
	attachAssets(issue, {
		fields: { customfield_12: null, customfield_13: [], customfield_14: [], customfield_15: [], summary: 'Name' },
		schema: { customfield_12: cmdb, customfield_13: cmdb, customfield_14: { custom: 'other' }, customfield_16: cmdb, summary: cmdb }
	}, () => valid);
	expect(objectFieldIds(issue)).toEqual(['customfield_12', 'customfield_13']);
	expect(assetsOf(issue)).toEqual([]);
	expect(objectFieldIds(structuredClone(issue))).toEqual([]);
	valid = false;
	expect(objectFieldIds(issue)).toEqual([]);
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
		{ browse: 'true' }, { browse: true, id: '88' }, { browse: true, startAt: -1 }, { browse: true, query: 'all' },
		{ ...anchor, direction: 'other' }, { ...anchor, anchor: '88) OR (' }, { ...anchor, workspaceId: undefined },
		{ ...anchor, workspaceId: 'invalid' }, { ...anchor, qlQuery: 'all' }, { ...anchor, startAt: 1.5 },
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

const host = 'https://example.atlassian.net';
const connected = base.slice(0, -1) + 'connectedtickets/88/tickets';
const ticketInput = { tickets: '88', workspaceId };
const ticket = { workspaceId, cloudId: cloud, siteUrl: host, id: '98', globalId: workspaceId + ':98', key: 'OPS-7', title: 'Private' };
const issue = { key: 'OPS-7', id: '98', self: host + '/rest/api/3/issue/98', fields: { summary: 'Verified', reporter: 'Private' } };
const links = (active?: () => boolean) => assetTickets(cloud, auth, ticketInput, host, active);
function queueLinks(tickets: unknown) {
	replies.push(Response.json(workspace), Response.json(row), Response.json({ tickets, allTicketsQuery: 'Never use' }));
}

test('linked issues require the same workspace, site and a fresh Jira permission check with the same grant', async () => {
	queueLinks([
		ticket, ticket, { ...ticket, key: 'OPS-9', id: '99', globalId: workspaceId + ':99' },
		{ ...ticket, cloudId: workspaceId, siteUrl: 'https://different.atlassian.net', key: 'OTHER-9' }
	]);
	replies.push(Response.json({ issues: [issue], isLast: true }));
	expect(await links()).toEqual({ issues: [{ key: 'OPS-7', summary: 'Verified' }] });
	expect(calls.map(r => [r.method, r.url])).toEqual([
		['GET', discovery], ['GET', base + '88'], ['GET', connected], ['POST', site + '/rest/api/3/search/jql']
	]);
	for (const request of calls) {
		expect(request.cache).toBe('no-store');
		expect(request.redirect).toBe('error');
		expect(request.headers.get('authorization')).toBe(auth);
	}
	expect(await calls[3].json()).toEqual({
		jql: 'key in (OPS-7,OPS-9)', fields: ['summary'], maxResults: 2, reconcileIssues: [98, 99]
	});
});

test('linked issues skip other sites and reject malformed links without searching Jira', async () => {
	for (const input of [{ tickets: '88' }, { ...ticketInput, id: '88' }, { ...ticketInput, tickets: '88/x' }])
		await expect(assetTickets(cloud, auth, input, host)).rejects.toThrow(TypeError);
	expect(calls).toHaveLength(0);
	for (const tickets of [[], [{ ...ticket, cloudId: workspaceId }]]) {
		queueLinks(tickets);
		expect(await links()).toEqual({ issues: [] });
	}
	for (const change of [
		{ key: 'OPS-7) OR (x' }, { id: '987654321987654321' }, { workspaceId: cloud }, { cloudId: undefined },
		{ siteUrl: host + '.other' }, { globalId: workspaceId + ':123' }, { key: undefined }
	]) {
		queueLinks([{ ...ticket, ...change }]);
		await expect(links()).rejects.toMatchObject({ status: 502 });
	}
	replies.push(Response.json(workspace), new Response(null, { status: 403 }));
	await expect(links()).rejects.toMatchObject({ status: 403 });
	expect(calls.at(-1)?.url).toBe(base + '88');
	expect(calls.some(r => r.method === 'POST')).toBe(false);
});

test('denied, stale, unexpected or mismatched issues never fall back to Assets metadata', async () => {
	queueLinks([ticket]);
	replies.push(Response.json({ issues: [] }));
	expect(await links()).toEqual({ issues: [] });
	for (const change of [{ id: '99' }, { key: 'OPS-1' }, { fields: {} }, { cloudId: workspaceId }, { self: host + '.other/rest/api/3/issue/98' }]) {
		queueLinks([ticket]);
		replies.push(Response.json({ issues: [{ ...issue, ...change }] }));
		await expect(links()).rejects.toMatchObject({ status: 502 });
	}
	queueLinks([ticket]);
	replies.push(new Response('Private', { status: 403 }));
	await expect(links()).rejects.toMatchObject({ status: 403, message: 'Assets unavailable.' });
	queueLinks([ticket]);
	await expect(links(() => replies.length > 0)).rejects.toMatchObject({ status: 403 });
	expect(calls.at(-1)?.url).toBe(connected);
	queueLinks([ticket]);
	replies.push(Response.json({ issues: [issue] }));
	await expect(links(() => replies.length > 0)).rejects.toMatchObject({ status: 403 });
});

test('linked issues bound reconciliation to one batch and flag incomplete results', async () => {
	queueLinks(Array.from({ length: 60 }, (_, i) => ({
		...ticket, key: 'OPS-' + (i + 1), id: String(i + 1), globalId: workspaceId + ':' + (i + 1)
	})));
	replies.push(Response.json({ issues: [], isLast: true }));
	expect(await links()).toEqual({ issues: [], partial: true });
	expect(calls).toHaveLength(4);
	const search = await calls[3].json();
	expect(search.maxResults).toBe(50);
	expect(search.reconcileIssues).toHaveLength(50);
	expect(search.jql).not.toContain('OPS-51');
	queueLinks([ticket]);
	replies.push(Response.json({ issues: [issue], nextPageToken: 'Private' }));
	expect(await links()).toEqual({ issues: [{ key: 'OPS-7', summary: 'Verified' }], partial: true });
});
