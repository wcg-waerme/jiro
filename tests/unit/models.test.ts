// bun test: a sync fetches in full only what changed; a refused transition rolls back. Jira is a fake fetch; there is no
// database here (db.ts), so the cache writes do nothing.
import { expect, test } from 'bun:test';
import { change } from '#lib/shared/jira/fields.ts';
import { updateLocks } from '#lib/shared/helpers/update-lock.ts';
import { draftsFor, forgetDrafts } from '#lib/modules/issue/model/drafts.model.ts';
import { api, JiraError, normalize, useSite } from '#lib/shared/jira/api.ts';
import { asking, assign, attach, comment, create, flush, issues, moveAllToStatus, notice, open, prioritize, queue, setField, setLabels, transition } from '#lib/modules/issue/model/index.ts';
import { BUILTIN, searchText, chooseField, fieldsFor, lists, rank, ranked, reviewerField, startField, sync } from '#lib/modules/views/model/index.ts';
import { error, me, offline } from '#lib/modules/session/model/index.ts';

const raw = (key: string, updated: string) => ({
	key,
	fields: { summary: key, status: { id: '1', name: 'To Do', statusCategory: { key: 'new' } }, project: { key: 'A', name: 'A', projectTypeKey: 'software' }, updated }
});

useSite('https://demo.atlassian.net');

let calls: string[] = [];
let jira: Record<string, string> = {};

// a test's own Jira for the requests it cares about; undefined falls through to the one below
let jiraSays: ((method: string, url: string, body: any, init?: RequestInit) => Response | undefined) | undefined;

globalThis.fetch = (async (url: string, init?: RequestInit) => {
	const mine = jiraSays?.(init?.method ?? 'GET', url, typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body, init);
	if (mine) return mine;
	// the site's fields, asked once before the first sync: no Team field here
	if (url.endsWith('/api/2/field')) return new Response('[]');
	const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
	calls.push(`${init?.method} ${url} ${body.jql ?? ''}`);
	if (url.includes('/issue/A-5?')) {
		// the slow half answers after the fast one: the issue shows before its transitions and changes
		if (url.includes('changelog')) {
			await Bun.sleep(20);
			return new Response(JSON.stringify({ key: 'A-5', fields: {}, transitions: [{ id: '31', name: 'Done', to: { id: '9', name: 'Done', statusCategory: { key: 'done' } } }], changelog: { histories: [{ id: 'h', created: 't', items: [{ field: 'status', fromString: 'Open', toString: 'Done' }] }] } }));
		}
		return new Response(JSON.stringify({ ...raw('A-5', 't'), names: {}, schema: {} }));
	}
	if (url.endsWith('/transitions')) return new Response(JSON.stringify({ errorMessages: ['Needs a resolution'] }), { status: 400 });
	const keys = body.jql.startsWith('key in') ? body.jql.slice(8, -1).split(',') : Object.keys(jira);
	return new Response(JSON.stringify({ issues: keys.map((k: string) => raw(k, jira[k])), isLast: true }));
}) as typeof fetch;

test('sync: one light search, then full fields only for new and changed issues', async () => {
	me.set({ user: { id: 'u', name: 'U' }, site: 'https://x.atlassian.net', kind: 'cloud' });
	const mine = BUILTIN[0];

	jira = { 'A-1': 't1', 'A-2': 't1' };
	await sync(mine, true);
	expect(lists.get().mine.keys).toEqual(['A-1', 'A-2']);
	expect(calls[1]).toContain('key in (A-1,A-2)');

	calls = [];
	jira = { 'A-1': 't1', 'A-2': 't2', 'A-3': 't1' };
	await sync(mine, true);
	expect(calls).toHaveLength(2);
	expect(calls[1]).toContain('key in (A-2,A-3)');
	expect(issues.get()['A-2'].updated).toBe('t2');

	calls = [];
	await sync(mine);
	expect(calls).toHaveLength(0); // synced under 30 s ago
});

test('fresh Insights slots do not retain closed issues from an earlier rule set', async () => {
	const old = { id: 'mine~rules~done', name: 'Insights', jql: 'statusCategory = Done AND project = A' };
	const before = jira;
	jira = { 'A-1': 't1' };
	await sync(old);
	expect(lists.get()[old.id].keys).toEqual(['A-1']);
	const next = { ...old, jql: 'statusCategory = Done AND project = B' };
	jira = { 'B-9': 't1' };
	await sync(next);
	expect(lists.get()[old.id].keys).toEqual(['B-9']);
	jira = before;
});

test('transition: the status changes at once and comes back when Jira refuses', async () => {
	const to = { id: '9', name: 'Done', cat: 'done' as const };
	const p = transition('A-1', { id: '31', name: 'Done', to });
	expect(issues.get()['A-1'].status.name).toBe('Done');
	await expect(p).rejects.toThrow('Needs a resolution');
	expect(issues.get()['A-1'].status.name).toBe('To Do');
});

test('open: the issue shows from the fast half, transitions and changes join it; one fetch at a time', async () => {
	calls = [];
	const p = open('A-5');
	expect(open('A-5')).toBe(p); // a prefetch and the opening share it
	await Bun.sleep(5);
	expect(issues.get()['A-5'].summary).toBe('A-5');
	expect(issues.get()['A-5'].transitions).toBeUndefined();
	await p;
	expect(issues.get()['A-5'].transitions?.[0].to.cat).toBe('done');
	expect(issues.get()['A-5'].history?.[0].items[0].to).toBe('Done');
	expect(calls.filter((c) => c.includes('/issue/A-5?'))).toHaveLength(2);
});

test('look: unread once updated after the last look; most recent last', async () => {
	const { look, seen, unread } = await import('#lib/modules/issue/model/index.ts');
	const i = { ...issues.get()['A-1'], updated: '2026-12-01T10:00:00.000+0100' };
	expect(unread(seen.get(), i)).toBe(false); // never opened
	look(i);
	look(issues.get()['A-2']);
	look(i);
	expect(Object.keys(seen.get()).slice(-2)).toEqual(['A-2', 'A-1']);
	// A list and its detail can represent one update with different offsets.
	expect(unread(seen.get(), { ...i, updated: '2026-12-01T09:00:00.000Z' })).toBe(false);
	expect(unread(seen.get(), { ...i, updated: '2026-12-01T09:01:00.000Z' })).toBe(true);
	expect(unread(seen.get(), { ...i, updated: '2026-12-01T10:10:00.000+0200' })).toBe(false);
});

const ok = (data: unknown = {}) => new Response(JSON.stringify(data));
const settle = () => Bun.sleep(5);

test('edits: what Jira is sent, shown at once; a refusal (the read-only proxy) puts the issue back', async () => {
	const sent: any[] = [];
	jiraSays = (method, url, body) => (method === 'PUT' ? (sent.push(body), ok()) : undefined);
	await assign('A-1', { id: 'acc', name: 'Ann' });
	await prioritize('A-1', { id: '2', name: 'High', icon: 'h.svg' });
	await setLabels('A-1', ['ui']);
	await setField('A-1', 'customfield_1', 'Size', change.option({ id: '11', name: 'XS' }));
	await setField('A-1', 'customfield_2', 'Due', change.date('2026-12-09'));
	expect(sent.map((b) => b.fields)).toEqual([{ assignee: { accountId: 'acc' } }, { priority: { id: '2' } }, { labels: ['ui'] }, { customfield_1: { id: '11' } }, { customfield_2: '2026-12-09' }]);
	const i = issues.get()['A-1'];
	expect([i.assignee?.name, i.priority, i.labels, i.props?.customfield_1.items, i.props?.customfield_2.items]).toEqual(['Ann', 'High', ['ui'], [{ text: 'XS' }], [{ at: '2026-12-09' }]]);
	// emptied: the field is gone, Jira gets null
	await setField('A-1', 'customfield_1', 'Size', change.option(null));
	expect(sent.at(-1).fields).toEqual({ customfield_1: null });
	expect(issues.get()['A-1'].props?.customfield_1).toBeUndefined();

	jiraSays = (method) => (method === 'PUT' ? new Response(JSON.stringify({ error: 'Read-only (JIRO_READONLY): nothing was sent to Jira' }), { status: 403 }) : undefined);
	await expect(assign('A-1', null)).rejects.toThrow('Read-only');
	expect(issues.get()['A-1'].assignee?.name).toBe('Ann');
	expect(queue.get()).toEqual([]);
	jiraSays = undefined;
});

test('offline: writes queue and keep showing; back online they go in order, a refused one is dropped with a notice', async () => {
	let online = false;
	const sent: string[] = [];
	const lifetimes: boolean[] = [];
	jiraSays = (method, url, _body, init) => {
		if (url.endsWith('/comment')) lifetimes.push(!!init?.keepalive);
		if (online && url.endsWith('/issue/A-2?fields=project'))
			return Response.json({ key: 'A-2', fields: { project: { key: 'A', projectTypeKey: 'software' } } });
		if (method === 'GET' || url.includes('/search')) return online ? undefined : (() => { throw new TypeError('Failed to fetch'); })();
		if (!online) throw new TypeError('Failed to fetch');
		sent.push(`${method} ${url.replace('/api/jira/demo.atlassian.net/api/', '')}`);
		return url.endsWith('/comment') ? new Response(JSON.stringify({ errorMessages: ['Comments are closed'] }), { status: 400 }) : ok();
	};
	await setLabels('A-2', ['later']);
	await comment('A-2', 'hello');
	await setLabels('A-2', ['later', 'more']);
	expect(queue.get().map((w) => w.label)).toEqual(['Changing the labels', 'Commenting', 'Changing the labels']);
	expect(issues.get()['A-2'].labels).toEqual(['later', 'more']);
	expect(issues.get()['A-2'].comments?.at(-1)).toMatchObject({ body: 'hello', pending: true });
	await flush();
	expect(queue.get()).toHaveLength(3); // still no Jira

	online = true;
	await flush();
	expect(sent).toEqual(['PUT 2/issue/A-2', 'POST 3/issue/A-2/comment', 'PUT 2/issue/A-2']);
	expect(lifetimes).toEqual([false]);
	expect(queue.get()).toEqual([]);
	expect(notice.get()).toBe('Commenting (A-2) was refused: Comments are closed');
	jiraSays = undefined;
});

test('attach: the files go as a form; each comes back with its media id from the redirect', async () => {
	let form: FormData | undefined;
	jiraSays = (method, url, body) => {
		if (url.endsWith('A-1?fields=project')) return ok(raw('A-1', 'now'));
		if (url.endsWith('/attachments')) return (form = body), ok([{ id: 7, filename: 'a.png', mimeType: 'image/png', size: 3 }]);
		if (url.includes('/attachment/content/7')) return new Response('x', { headers: { 'X-Jira-Location': 'https://api.media.atlassian.com/file/3134fbe3-efd7-4c8f-9604-6bd9bf4d62a6/binary?token=t' } });
	};
	const out = await attach('A-1', [new File(['abc'], 'a.png', { type: 'image/png' })]);
	expect((form!.get('file') as File).name).toBe('a.png');
	expect(out).toMatchObject([{ id: '7', name: 'a.png', mime: 'image/png', mediaId: '3134fbe3-efd7-4c8f-9604-6bd9bf4d62a6' }]);
	expect(issues.get()['A-1'].attachments?.at(-1)?.mediaId).toBe('3134fbe3-efd7-4c8f-9604-6bd9bf4d62a6');
	jiraSays = undefined;
});

test('opening a Cloud issue resolves its images even when history is unavailable', async () => {
	const original = me.get();
	const id = '3134fbe3-efd7-4c8f-9604-6bd9bf4d62a6';
	let headers = new Headers();
	me.set({ user: { id: 'u', name: 'U' }, site: 'https://demo.atlassian.net', sessionId: 'session', kind: 'cloud' });
	jiraSays = (_method, url, _body, init) => {
		if (url.includes('/issue/B-8?')) {
			if (url.includes('changelog')) return Response.json({ error: 'History disabled' }, { status: 403 });
			const issue = raw('B-8', 'now');
			return ok({ ...issue, fields: { ...issue.fields, attachment: [{ id: 8, filename: 'result.png', mimeType: 'image/png' }] } });
		}
		if (url.includes('/attachment/content/8')) {
			headers = new Headers(init?.headers);
			return new Response(null, { status: 204, headers: { 'X-Jiro-Media-Id': id } });
		}
	};
	try {
		await open('B-8');
		expect(headers.get('Range')).toBe('bytes=0-0');
		expect(headers.get('X-Jiro-Media-Id')).toBe('1');
		expect(headers.get('X-Jiro-Session')).toBe('session');
		expect(issues.get()['B-8'].attachments?.[0].mediaId).toBe(id);
		expect(error.get()).toBe('History disabled');
	} finally {
		jiraSays = undefined;
		error.set('');
		me.set(original);
	}
});

test('create: Jira gets the fields and the new issue is fetched', async () => {
	let body: any;
	jiraSays = (method, url, b) => {
		if (method === 'POST' && url.endsWith('/api/3/issue')) return (body = b), ok({ key: 'A-9' });
		if (url.includes('/issue/A-9?')) return ok({ ...raw('A-9', 't'), names: {}, schema: {} });
	};
	expect(await create({ project: { key: 'A' }, issuetype: { id: '1' }, summary: 'New' })).toBe('A-9');
	expect(body.fields.summary).toBe('New');
	await settle();
	expect(issues.get()['A-9'].summary).toBe('A-9');
	jiraSays = undefined;
});

test('sync errors: a background board Jira refuses is no error of the page; no answer at all is offline', async () => {
	error.set('');
	const board = { id: 'b-7', name: 'Board', jql: '', board: { id: 7, type: 'kanban' } };
	jiraSays = (method, url) => (url.includes('board/7/configuration') ? new Response(JSON.stringify({ errorMessages: ['No access'] }), { status: 403 }) : undefined);
	await sync(board, true, 0, true);
	expect(error.get()).toBe('');

	await sync(board, true);
	expect(error.get()).toBe('No access');
	expect(offline.get()).toBe(false);

	jiraSays = () => {
		throw new TypeError('Failed to fetch');
	};
	await sync(BUILTIN[0], true);
	expect(offline.get()).toBe(true);

	jiraSays = undefined;
	await sync(BUILTIN[0], true);
	expect(error.get()).toBe('');
	expect(offline.get()).toBe(false);
});

test('a Team field’s choices: the last ones at once (avatars too), then Jira’s', async () => {
	const { findTeams } = await import('#lib/modules/issue/model/index.ts');
	(globalThis as any).DOMParser ??= class {
		parseFromString = (s: string) => ({ body: { textContent: s.replace(/<[^>]+>/g, '') } });
	};
	let up = true;
	jiraSays = (_m, url) => {
		if (!up) return new Response('', { status: 503 });
		if (url.includes('autocompletedata/suggestions')) return new Response(JSON.stringify({ results: [{ value: 't1', displayName: 'Lyra' }] }));
		if (url.endsWith('/search/jql')) return new Response(JSON.stringify({ issues: [{ fields: { customfield_9: { avatarUrl: 'lyra.png' } } }] }));
	};
	const early: unknown[] = [];
	expect(await findTeams('customfield_9', '', (t) => early.push(t))).toEqual([{ id: 't1', name: 'Lyra', icon: 'lyra.png' }]);
	expect(early).toEqual([[{ id: 't1', name: 'Lyra', icon: undefined }]]); // nothing cached yet

	up = false;
	early.length = 0;
	await findTeams('customfield_9', '', (t) => early.push(t)).catch(() => null);
	expect(early).toEqual([[{ id: 't1', name: 'Lyra', icon: 'lyra.png' }]]);
	jiraSays = undefined;
});

const until = async (ready: () => boolean) => {
	while (!ready()) await Bun.sleep(1);
};

test('a transition Jira wants a field for: asked, then made again with the answer; giving up leaves the issue', async () => {
	me.set({ user: { id: 'u', name: 'U' }, site: 'https://x.atlassian.net', kind: 'cloud' });
	issues.set({ 'A-7': { key: 'A-7', summary: 'x', status: { id: '1', name: 'To Do', cat: 'new' }, props: {} } as any });
	const done = { id: '31', name: 'Done', to: { id: '9', name: 'Done', cat: 'done' as const } };
	const sent: any[] = [];
	jiraSays = (method, url, body) => {
		if (url.includes('transitionId=31'))
			return new Response(JSON.stringify({ transitions: [{ id: '31', fields: { resolution: { name: 'Resolution', required: true, schema: { type: 'resolution' }, allowedValues: [{ id: '5', name: 'Fixed' }] }, summary: { name: 'Summary', required: true, schema: { type: 'string' } } } }] }));
		if (method === 'POST' && url.endsWith('/transitions')) {
			sent.push(body);
			return body.fields ? new Response('{}') : new Response(JSON.stringify({ errors: { resolution: 'Resolution is required' } }), { status: 400 });
		}
		if (url.includes('/issue/A-7?')) return new Response(JSON.stringify({ ...raw('A-7', 't'), names: {}, schema: {} }));
	};
	try {
		const moving = transition('A-7', done);
		await until(() => !!asking.get());
		expect(asking.get()!.fields.map(([id]) => id)).toEqual(['resolution']);
		// put back while it is asked
		expect(issues.get()['A-7'].status.name).toBe('To Do');
		asking.get()!.answer({ resolution: { id: '5' } });
		await moving;
		expect(sent).toEqual([{ transition: { id: '31' } }, { transition: { id: '31' }, fields: { resolution: { id: '5' } } }]);

		const again = transition('A-7', done);
		await until(() => !!asking.get());
		asking.get()!.answer(null);
		await again;
		expect(sent).toHaveLength(3);
		expect(asking.get()).toBeNull();

		// Two independent actions with the same screen must never reuse the other answer.
		issues.set({ ...issues.get(), 'A-8': { ...issues.get()['A-7'], key: 'A-8' } });
		const both = Promise.all([transition('A-7', done), transition('A-8', done)]);
		await until(() => sent.length === 5);
		await until(() => !!asking.get());
		const first = asking.get()!;
		first.answer({ resolution: { id: '5' } });
		await until(() => !!asking.get());
		expect(asking.get()!.key).not.toBe(first.key);
		asking.get()!.answer({ resolution: { id: '6' } });
		await both;
		expect(asking.get()).toBeNull();
		expect(sent.slice(5).map((body) => body.fields.resolution.id)).toEqual(['5', '6']);
	} finally {
		jiraSays = undefined;
	}
});

test('bulk transitions ask once per compatible screen across workers and discard answers and cancellations afterwards', async () => {
	me.set({ user: { id: 'u', name: 'U' }, site: 'https://x.atlassian.net', kind: 'cloud' });
	const done = { id: '31', name: 'Done', to: { id: '9', name: 'Done', cat: 'done' as const } };
	const keys = ['A-1', 'A-2', 'A-3', 'A-4', 'A-5', 'A-6', 'B-1'];
	const reset = () => issues.set(Object.fromEntries(keys.map((key) => [key, {
		...normalize(raw(key, 't')), project: { key: key[0], name: key[0] }, transitions: [done]
	}])));
	const sent: Record<string, string> = {};
	jiraSays = (method, url, body) => {
		const key = url.match(/\/issue\/([AB]-\d+)/)?.[1];
		if (!key) return;
		if (url.includes('transitionId=31')) {
			// A-5 reaches the next worker round with the same choices in a different order.
			const ids = key === 'A-6' ? ['3'] : key === 'A-5' ? ['2', '1'] : ['1', '2'];
			const resolution = { name: 'Resolution', schema: { type: 'resolution' }, allowedValues: ids.map((id) => ({ id, name: id })) };
			return Response.json({ transitions: [{ id: '31', fields: { resolution } }] });
		}
		if (method === 'POST') {
			if (!body.fields) return Response.json({ errors: { resolution: 'Required' } }, { status: 400 });
			sent[key] = body.fields.resolution.id;
			return Response.json({});
		}
		return Response.json({ ...raw(key, 't'), names: {}, schema: {} });
	};
	let prompts = 0;
	let cancel = true;
	const stop = asking.listen((a) => {
		if (!a) return;
		prompts++;
		const id = a.key === 'A-6' ? '3' : a.key === 'B-1' ? '2' : '1';
		queueMicrotask(() => a.answer(cancel && id === '1' ? null : { resolution: { id } }));
	});
	try {
		reset();
		expect(await moveAllToStatus(keys, 'Done')).toBe('5 of 7 cancelled');
		expect(prompts).toBe(3);
		expect(sent).toEqual({ 'A-6': '3', 'B-1': '2' });

		cancel = false;
		reset();
		expect(await moveAllToStatus(keys, 'Done')).toBe('');
		expect(prompts).toBe(6);
		expect(sent).toEqual({ 'A-1': '1', 'A-2': '1', 'A-3': '1', 'A-4': '1', 'A-5': '1', 'A-6': '3', 'B-1': '2' });
	} finally {
		stop();
		jiraSays = undefined;
	}
});

test('Jira says not now: a 503 keeps a queued write, a lost session too; a 429 pauses every call for the time it names', async () => {
	me.set({ user: { id: 'u', name: 'U' }, site: 'https://x.atlassian.net', kind: 'cloud' });
	issues.set({ 'A-8': { key: 'A-8', summary: 'x', labels: [], status: { id: '1', name: 'To Do', cat: 'new' } } as any });
	let status = 503;
	let asked = 0;
	jiraSays = (method, url) => (url.includes('/issue/A-8') ? (asked++, method === 'PUT' ? new Response('{}', { status, headers: { 'Retry-After': '0.05' } }) : new Response(JSON.stringify({ ...raw('A-8', 't'), names: {}, schema: {} }))) : undefined);
	try {
		// no refusal: the change stays and waits
		await setLabels('A-8', ['later']);
		expect(queue.get()).toHaveLength(1);
		expect(issues.get()['A-8'].labels).toEqual(['later']);
		// the try the queueing itself started
		await flush();
		status = 401;
		await flush();
		expect(queue.get()).toHaveLength(1);
		expect(me.get()).toBeNull();

		me.set({ user: { id: 'u', name: 'U' }, site: 'https://x.atlassian.net', kind: 'cloud' });
		status = 429;
		await flush();
		expect(queue.get()).toHaveLength(1);
		// until that time is over nothing reaches Jira
		asked = 0;
		expect(await api('GET', 'api/2/issue/A-8').catch((e) => (e as JiraError).status)).toBe(429);
		expect(asked).toBe(0);
		await Bun.sleep(60);
		status = 200;
		await flush();
		expect(queue.get()).toHaveLength(0);
	} finally {
		jiraSays = undefined;
	}
});

test('rank: a view ordered by rank reorders at once and tells Jira; a refusal puts the order back; others stay put', async () => {
	expect([ranked('project = A ORDER BY Rank ASC'), ranked('x = 1 order by rank desc, created'), ranked('x = 1 ORDER BY updated DESC')]).toEqual(['asc', 'desc', null]);
	const view = { id: 'r', name: 'Ranked', jql: 'project = A ORDER BY Rank' };
	const sent: any[] = [];
	let refuse = false;
	jiraSays = (method, url, body) => {
		if (!url.endsWith('/agile/1.0/issue/rank')) return;
		sent.push(body);
		return refuse ? new Response(JSON.stringify({ errorMessages: ['No ranking here'] }), { status: 403 }) : new Response(null, { status: 204 });
	};
	lists.set({ ...lists.get(), r: { keys: ['A-1', 'A-2', 'A-3'], at: 1 }, mine: { keys: ['A-1', 'A-2'], at: 1 } });

	const p = rank(view, 'A-3', { before: 'A-1' });
	expect(lists.get().r.keys).toEqual(['A-3', 'A-1', 'A-2']);
	await p;
	await rank(view, 'A-3', { after: 'A-2' });
	// where it already is: nothing to ask
	await rank(view, 'A-3', { after: 'A-2' });
	expect(sent).toEqual([
		{ issues: ['A-3'], rankBeforeIssue: 'A-1' },
		{ issues: ['A-3'], rankAfterIssue: 'A-2' }
	]);

	// lowest first: before on screen is after in rank
	await rank({ ...view, jql: 'project = A ORDER BY Rank DESC' }, 'A-3', { before: 'A-1' });
	expect(sent[2]).toEqual({ issues: ['A-3'], rankAfterIssue: 'A-1' });

	// The narrower list can include a card outside the base board's first page.
	const filtered = { ...view, id: 'r~rules' };
	lists.set({ ...lists.get(), [filtered.id]: { keys: ['A-4', 'A-6'], at: 1 } });
	await rank(filtered, 'A-4', { after: 'A-6' }, view.id);
	expect(sent.at(-1)).toEqual({ issues: ['A-4'], rankAfterIssue: 'A-6' });
	expect(lists.get()[filtered.id].keys).toEqual(['A-6', 'A-4']);
	expect(lists.get().r.at).toBe(0);
	refuse = true;
	await expect(rank(view, 'A-2', { before: 'A-3' })).rejects.toThrow('No ranking here');
	expect(lists.get().r.keys).toEqual(['A-3', 'A-1', 'A-2']);

	await rank(BUILTIN[0], 'A-2', { before: 'A-1' });
	expect(lists.get().mine.keys).toEqual(['A-1', 'A-2']);
	jiraSays = undefined;
});

test('a site’s Start date and Reviewer: Jira’s English names by default, the field the user names instead', async () => {
	jiraSays = (_, url) =>
		url.endsWith('/api/2/field')
			? new Response(JSON.stringify([{ id: 'customfield_3', name: 'Start date', schema: { type: 'date' } }, { id: 'customfield_7', name: 'Начало', schema: { type: 'date' } }, { id: 'customfield_9', name: 'Ревьюер', schema: { type: 'array', items: 'user' } }, { id: 'summary', name: 'Summary', schema: { type: 'string' } }]))
			: undefined;
	expect((await fieldsFor('start')).fields.map((f) => f.id).sort()).toEqual(['customfield_3', 'customfield_7']);
	expect(await fieldsFor('reviewer')).toEqual({ fields: [{ id: 'customfield_9', name: 'Ревьюер' }], current: undefined });

	await chooseField('reviewer', 'customfield_9');
	await chooseField('start', 'customfield_7');
	expect([startField.get(), reviewerField.get(), (await fieldsFor('start')).current]).toEqual(['customfield_7', 'customfield_9', 'customfield_7']);
	await chooseField('start', null);
	await chooseField('reviewer', null);
	expect([startField.get(), reviewerField.get()]).toEqual(['customfield_3', null]);
	jiraSays = undefined;
});

test('changing a sprint from either view keeps the other view and past sprints in sync', async () => {
	const { sprintField, toSprint } = await import('#lib/modules/issue/model/index.ts');
	const { sprints } = await import('#lib/modules/views/model/index.ts');
	const previous = { field: sprintField.get(), values: sprints.get(), issues: issues.get() };
	const current = { id: 1, name: 'Current', state: 'active' as const };
	const next = { id: 2, name: 'Later', state: 'future' as const };
	const key = 'A-7', field = 'customfield_6';
	const pick = (name: string) => ({ text: name });
	try {
		sprintField.set(field);
		sprints.set({ 7: [current, next] });
		issues.set({ [key]: { ...normalize(raw(key, 't')), sprint: current, props: { [field]: { name: 'Sprint', items: [pick('Past'), pick('Current')] } } } });
		jiraSays = () => Response.json({});
		await setField(key, field, 'Sprint', change.sprint({ id: '2', name: 'Later' }));
		expect(issues.get()[key].sprint).toEqual(next);
		expect(issues.get()[key].props![field].items).toEqual([pick('Past'), pick('Later')]);
		await toSprint(key, null);
		expect(issues.get()[key].sprint).toBeNull();
		expect(issues.get()[key].props![field].items).toEqual([pick('Past')]);
		await toSprint(key, current);
		expect(issues.get()[key].props![field].items).toEqual([pick('Past'), pick('Current')]);
	} finally {
		jiraSays = undefined;
		sprintField.set(previous.field);
		sprints.set(previous.values);
		issues.set(previous.issues);
	}
});

test('bulk transition screens omit optional edits and require a separate text answer per issue', async () => {
	me.set({ user: { id: 'u', name: 'U' }, site: 'https://x.atlassian.net', kind: 'cloud' });
	const t = { id: '32', hasScreen: true, name: 'Start', to: { id: '4', name: 'Started', cat: 'indeterminate' as const } };
	const keys = ['A-51', 'A-52'];
	issues.set(Object.fromEntries(keys.map((k) => [k, { ...normalize(raw(k, 'now')), transitions: [t] }])));
	const writes: Record<string, unknown> = {};
	const questions: string[][] = [];
	jiraSays = (method, url, body) => {
		const key = url.match(/\/issue\/(A-5[12])/i)?.[1];
		if (!key) return;
		if (url.includes('transitionId=')) return Response.json({ transitions: [{ id: '32', fields: {
			description: { name: 'Description', schema: { type: 'string' } },
			customfield_37: { name: 'Reason', required: true, schema: { type: 'string' } }
		} }] });
		if (method === 'POST') writes[key] = body.fields;
		return Response.json({ ...raw(key, 'now'), names: {}, schema: {} });
	};
	const stop = asking.listen((q) => {
		if (!q) return;
		questions.push(q.fields.map(([id]) => id));
		queueMicrotask(() => q.answer({ customfield_37: q.key }));
	});
	try {
		expect(await moveAllToStatus(keys, 'Started')).toBe('');
		expect(questions).toEqual([['customfield_37'], ['customfield_37']]);
		expect(writes).toEqual({ 'A-51': { customfield_37: 'A-51' }, 'A-52': { customfield_37: 'A-52' } });
	} finally {
		stop();
		jiraSays = undefined;
	}
});

const workflow = { id: '90', hasScreen: true, name: 'Close', to: { id: '9', name: 'Done', cat: 'done' as const } };
const account = { user: { id: 'agent', name: 'Agent' }, site: 'https://workflow.invalid', kind: 'cloud' as const };
function workflowScreen(service = true, required = true) {
	me.set(account);
	const issue = raw('A-91', 'now');
	if (service) issue.fields.project.projectTypeKey = 'service_desk';
	issues.set({ [issue.key]: normalize(issue) });
	const state = {
		agent: true, loseResponse: false, needsReason: false, issue,
		writes: [] as unknown[], read: () => draftsFor(account.site, account.user.id)!.get(),
		close() {
			jiraSays = undefined;
			forgetDrafts(account.site, account.user.id);
		}
	};
	jiraSays = (method, url, body) => {
		if (url.includes('transitionId=')) return Response.json({ transitions: [{ id: workflow.id, fields: {
			comment: { name: 'Reason', required, operations: ['add'] },
			customfield_55: { name: 'Next review', required: true, schema: { type: 'date' } }
		} }] });
		if (url.includes('mypermissions?')) return Response.json({ permissions: {
			SERVICEDESK_AGENT: { havePermission: state.agent }, ADD_COMMENTS: { havePermission: true }
		} });
		if (url.endsWith('request/A-91')) return Response.json({ issueKey: issue.key, serviceDeskId: '4' });
		if (url.includes('/issue/A-91?')) return Response.json({ ...issue, names: {}, schema: {} });
		if (method === 'POST') {
			state.writes.push(body);
			if (state.loseResponse) throw new TypeError('Network interrupted');
			if (url.endsWith('request/A-91/comment')) return Response.json({ id: 'c1', public: body.public });
			if (state.needsReason && !body.update) return Response.json({ errors: { comment: 'Please explain.' } }, { status: 400 });
			return new Response(null, { status: 204 });
		}
	};
	return state;
}

const review = { customfield_55: '2027-01-21' };
test('an optional internal note uses JSM only after the move, never the transition comment field', async () => {
	const state = workflowScreen(true, false);
	try {
		const moving = transition('A-91', workflow);
		await until(() => !!asking.get());
		asking.get()!.answer(review, { audience: 'internal', text: 'Confidential' });
		await moving;
		expect(state.writes).toEqual([{ transition: { id: '90' }, fields: review }, { public: false, body: 'Confidential' }]);
		expect(updateLocks.get()).toBe(0);
	} finally { state.close(); }
});

test('the model blocks a required private workflow comment and raw comment fields before any write', async () => {
	const state = workflowScreen();
	try {
		const moving = transition('A-91', workflow);
		await until(() => !!asking.get());
		asking.get()!.answer(review, { audience: 'internal', text: 'Confidential' });
		await expect(moving).rejects.toThrow('internal note in Jira');
		await expect(transition('A-91', workflow, { comment: 'Confidential' })).rejects.toThrow('workflow comment');
		expect(state.writes).toEqual([]);
	} finally { state.close(); }
});

test('a public workflow reply rechecks agent rights and never replays an unconfirmed transition', async () => {
	const state = workflowScreen();
	try {
		const move = async (agent: boolean, text: string) => {
			const moving = transition('A-91', workflow);
			await until(() => !!asking.get());
			expect(asking.get()?.comment?.required).toBe(true);
			state.agent = agent;
			asking.get()!.answer(review, { audience: 'public', text });
			await moving;
		};
		await expect(move(false, 'First')).rejects.toThrow('Nothing was sent');
		expect(state.writes).toEqual([]);
		state.agent = true;
		state.loseResponse = true;
		await expect(move(true, 'Second')).rejects.toThrow('Check the issue');
		expect(state.writes).toEqual([{
			transition: { id: '90' }, fields: review, update: { comment: [{ add: { body: 'Second' } }] }
		}]);
		expect(state.read()).toEqual({ 'A-91:jsm:public': 'Second\nFirst' });
		expect(issues.get()['A-91'].status.id).toBe('1');
		expect(queue.get()).toEqual([]);
		expect(updateLocks.get()).toBe(0);
	} finally { state.close(); }
});

test('an ordinary workflow validator can request a comment without discarding already completed fields', async () => {
	const state = workflowScreen(false, false);
	state.needsReason = true;
	try {
		const moving = transition('A-91', workflow);
		await until(() => !!asking.get());
		asking.get()!.answer(review);
		await until(() => !!asking.get());
		expect(asking.get()?.fields).toEqual([]);
		expect(asking.get()?.comment?.required).toBe(true);
		expect(asking.get()?.refusal).toBe('Please explain.');
		asking.get()!.answer({}, { audience: 'ordinary', text: 'Reviewed' });
		await moving;
		expect(state.writes).toEqual([{ transition: { id: '90' }, fields: review }, {
			transition: { id: '90' }, fields: review, update: { comment: [{ add: { body: 'Reviewed' } }] }
		}]);
	} finally { state.close(); }
});

test('moving an issue to a service project invalidates its open ordinary comment form', async () => {
	const state = workflowScreen(false);
	try {
		const moving = transition('A-91', workflow);
		await until(() => !!asking.get());
		state.issue.fields.project.projectTypeKey = 'service_desk';
		asking.get()!.answer(review, { audience: 'ordinary', text: 'Do not publish to customers' });
		await expect(moving).rejects.toThrow('Nothing was sent');
		expect(state.writes).toEqual([]);
		expect(state.read()).toEqual({ 'A-91': {
			type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Do not publish to customers' }] }]
		} });
	} finally { state.close(); }
});

test('bulk moves cannot publish a required comment on behalf of several requests', async () => {
	const state = workflowScreen();
	const keys = ['A-91', 'A-92'];
	issues.set(Object.fromEntries(keys.map((key) => [key, { ...normalize(state.issue), key, transitions: [workflow] }])));
	const missing: string[][] = [];
	const stop = asking.listen((q) => {
		if (!q) return;
		missing.push(q.missing);
		queueMicrotask(() => q.answer(null));
	});
	try {
		expect(await moveAllToStatus(keys, 'Done')).toContain('2 of 2 cancelled');
		expect(missing).toEqual([['Reason'], ['Reason']]);
		expect(state.writes).toEqual([]);
	} finally {
		stop();
		state.close();
	}
});

test('text search edits only its own prefix while retaining filters, groups and sort', () => {
	const q = `text ~ "a \\"quoted\\" term*" AND (status = Open OR reporter = currentUser()) ORDER BY priority`;
	expect(searchText(q)).toBe('a "quoted" term');
	expect(searchText(q, '')).toBe('(status = Open OR reporter = currentUser()) ORDER BY priority');
	expect(searchText(q, 'demo-17')).toBe('key = DEMO-17 AND (status = Open OR reporter = currentUser()) ORDER BY priority');
	expect(searchText('project = OPS OR project = DEV', 'abc')).toBe('text ~ "abc*" AND (project = OPS OR project = DEV)');
	expect(searchText('summary ~ "key = APP-1"')).toBe('');
});
