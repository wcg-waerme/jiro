// bun test: a view past CAP syncs its first CAP issues, and STEP more each time its list's end asks
import { expect, test } from 'bun:test';
import { useSite } from '#lib/shared/jira/api.ts';
import { CAP, cut, extent, lists, more, sync, teamField } from '#lib/modules/views/model/index.ts';
import { issues, invalidateIssueRead, sprintField } from '#lib/modules/issue/model/issue.model.ts';
import { linked, mrFieldIds } from '#lib/modules/issue/model/mr.model.ts';
import { me } from '#lib/modules/session/model/index.ts';

useSite('https://demo.atlassian.net');
const ALL = Array.from({ length: 6500 }, (_, n) => `A-${n + 1}`);
const raw = (key: string) => ({ key, fields: { summary: key, status: { id: '1', name: 'Open', statusCategory: { key: 'new' } }, project: { key: 'A', name: 'A' }, updated: 't' } });

// Cloud's search: pages of 100 by token; a key search answers those keys
globalThis.fetch = (async (url: string, init?: RequestInit) => {
	if (!url.includes('/search/jql')) return new Response('[]');
	const body = JSON.parse(init!.body as string);
	if (body.jql.startsWith('key in')) return new Response(JSON.stringify({ issues: body.jql.slice(8, -1).split(',').map(raw) }));
	const from = Number(body.nextPageToken ?? 0);
	const page = ALL.slice(from, from + 100);
	return new Response(JSON.stringify({ issues: page.map(raw), nextPageToken: from + 100 < ALL.length ? String(from + 100) : undefined }));
}) as typeof fetch;

test('a view past CAP: its first CAP, then 1000 more a time till Jira has no more', async () => {
	me.set({ user: { id: 'u', name: 'U' }, site: 'https://demo.atlassian.net', kind: 'cloud' });
	const view = { id: 'big', name: 'Big', jql: 'project = A' };
	await sync(view, true);
	expect(lists.get().big.keys).toHaveLength(CAP);
	expect(cut(lists.get(), extent.get(), 'big')).toBe(true);

	expect(await more(view)).toBe(true);
	expect(lists.get().big.keys).toHaveLength(CAP + 1000);
	expect(await more(view)).toBe(true);
	expect(lists.get().big.keys).toHaveLength(6500);
	expect(cut(lists.get(), extent.get(), 'big')).toBe(false);
	expect(await more(view)).toBe(false);
});

test('a cold OAuth list fetches each page once with custom fields, then returns to light deltas', async () => {
	const before = { fetch, me: me.get(), issues: issues.get(), lists: lists.get(), mrs: linked.get(), ids: mrFieldIds.get(), team: teamField.get(), sprint: sprintField.get() };
	const view = { id: 'cold', name: 'Cold', jql: 'project = A' };
	const mr = 'https://git.invalid/example/app/-/merge_requests/1';
	const queries: Array<{ jql: string; fields: string[]; nextPageToken?: string }> = [];
	let revoke = false;
	globalThis.fetch = (async (_: string, init?: RequestInit) => {
		const body = JSON.parse(init!.body as string);
		queries.push(body);
		const row = raw(body.nextPageToken ? 'A-2' : 'A-1');
		if (revoke) invalidateIssueRead(row.key);
		Object.assign(row.fields, { customfield_7: { name: 'Ops' }, customfield_8: mr });
		return Response.json({ issues: [row], nextPageToken: body.nextPageToken ? undefined : 'next' });
	}) as typeof fetch;
	try {
		me.set({ user: { id: 'u', name: 'U' }, site: 'https://demo.atlassian.net', kind: 'cloud', oauth: true });
		issues.set({});
		teamField.set('customfield_7');
		sprintField.set(null);
		mrFieldIds.set(['customfield_8']);
		await sync(view, true);
		expect(queries.map(q => q.jql)).toEqual([view.jql, view.jql]);
		for (const { fields } of queries) expect(fields).toEqual(expect.arrayContaining(['summary', 'updated', 'customfield_7', 'customfield_8']));
		expect(lists.get().cold.keys).toEqual(['A-1', 'A-2']);
		expect(issues.get()['A-2'].team).toBe('Ops');
		expect(linked.get()['A-2']).toEqual([mr]);

		queries.length = 0;
		await sync(view, true);
		expect(queries.map(q => q.fields)).toEqual([['updated', 'customfield_8'], ['updated', 'customfield_8']]);

		revoke = true;
		issues.set({});
		lists.set({});
		await sync(view, true);
		expect(issues.get()).toEqual({});
		expect(lists.get()).toEqual({});
	} finally {
		globalThis.fetch = before.fetch;
		me.set(before.me);
		issues.set(before.issues);
		lists.set(before.lists);
		linked.set(before.mrs);
		mrFieldIds.set(before.ids);
		teamField.set(before.team);
		sprintField.set(before.sprint);
	}
});
