import { afterEach, beforeEach, expect, test } from 'bun:test';
import * as db from '#lib/shared/db/db.ts';
import { FIELDS, normalize } from '#lib/shared/jira/api.ts';
import { error, me, offline, recover } from '#lib/modules/session/model/session.model.ts';
import { each, remember, undos } from '#lib/modules/issue/model/edit-history.ts';
import { deleteComment, rename } from '#lib/modules/issue/model/edit.model.ts';
import { draftsFor } from '#lib/modules/issue/model/drafts.model.ts';
import { IssueAccessLost, loadIssueAccess } from '#lib/modules/issue/model/issue-security.model.ts';
import { linked, pipelineEvents, loadMr, mrs } from '#lib/modules/issue/model/mr.model.ts';
import { eventsOf } from '#lib/modules/issue/model/events.ts';
import { issues, open, seen, suspendCommentAccess } from '#lib/modules/issue/model/issue.model.ts';
import { fillInbox, inbox, inboxItems, notifyInbox, unreadInbox } from '#lib/modules/views/model/inbox.model.ts';
import { lists } from '#lib/modules/views/model/navigation.model.ts';

const account = { site: 'https://sandbox.invalid', kind: 'cloud' as const, oauth: true, sessionId: 'original', user: { id: 'me', name: 'Me' } };
const key = 'NEWS-1';
const created = '2026-03-01T10:00:00Z';
const author = { accountId: 'other', displayName: 'Other' };
const fields = {
	summary: 'Pending', updated: created, project: { key: 'NEWS', projectTypeKey: 'software' },
	status: { id: '1', name: 'To do' }, comment: { comments: [], total: 0 }
};
const changelog = { histories: [{ id: '5', created, author, items: [{ field: 'status', toString: 'To do' }] }] };
const combined = 'api/3/issue/NEWS-1?fields=' + [...FIELDS, 'comment'].join(',') + '&expand=changelog';
let restore: () => void;

beforeEach(() => {
	const old = { fetch, me: me.get(), offline: offline.get(), error: error.get(), issues: issues.get(), lists: lists.get() };
	restore = () => {
		globalThis.fetch = old.fetch;
		me.set(old.me);
		offline.set(old.offline);
		error.set(old.error);
		issues.set(old.issues);
		lists.set(old.lists);
	};
	me.set(account);
	offline.set(false);
	issues.set({ [key]: normalize({ key, fields }) });
	lists.set({ inbox: { keys: [key], at: Date.now() } });
});
afterEach(() => restore());

test('OAuth Inbox reads changes with the issue, retaining paged mentions and skipping edit and media probes', async () => {
	const calls: string[] = [];
	const reply = { id: '1', created, author, body: '[~accountid:me] review' };
	const before = seen.get();
	globalThis.fetch = (async (url: string) => {
		calls.push(url);
		if (url.includes('/comment?')) return Response.json({ comments: [reply], total: 1 });
		return Response.json({ key, changelog, fields: { ...fields, issuetype: { hierarchyLevel: 1 },
			attachment: [{ id: '2', filename: 'test.png' }], comment: { comments: [], total: 1 } } });
	}) as typeof fetch;
	await fillInbox();
	await fillInbox();
	expect(calls).toHaveLength(2);
	expect(calls[0].endsWith(combined)).toBe(true);
	expect(calls[1]).toContain('/comment?');
	expect(eventsOf(issues.get()[key], account.user).map(e => e.kind).sort()).toEqual(['mention', 'status']);
	expect(seen.get()).toBe(before);
});

test('opening a ticket during Inbox loading takes precedence and requests its transitions', async () => {
	const started = Promise.withResolvers<void>();
	const release = Promise.withResolvers<Response>();
	globalThis.fetch = (async (url: string) => {
		if (url.endsWith(combined)) { started.resolve(); return release.promise; }
		if (url.includes('transitions')) return Response.json({ changelog, transitions: [{ id: '2', name: 'Start', to: fields.status }] });
		if (url.endsWith('editmeta')) return Response.json({}, { status: 403 });
		return Response.json({ key, fields: { ...fields, summary: 'Latest' } });
	}) as typeof fetch;
	const background = fillInbox();
	await started.promise;
	await open(key);
	release.resolve(Response.json({ key, fields, changelog }));
	await background;
	expect(issues.get()[key].summary).toBe('Latest');
	expect(issues.get()[key].transitions?.[0].name).toBe('Start');
});

test('a session switch drops the old Inbox result and stops its remaining queue', async () => {
	const second = 'NEWS-2';
	issues.set({ ...issues.get(), [second]: normalize({ key: second, fields }) });
	lists.set({ inbox: { keys: [key, second], at: Date.now() } });
	let calls = 0;
	globalThis.fetch = (async () => {
		calls++;
		me.set({ ...account, sessionId: 'next' });
		return Response.json({ key, fields, changelog });
	}) as typeof fetch;
	await fillInbox();
	expect(calls).toBe(1);
	expect(issues.get()[key].history).toBeUndefined();
});

test('missing history falls back to one history read, a denial never retries', async () => {
	const calls: string[] = [];
	let allowed = true;
	globalThis.fetch = (async (url: string) => {
		calls.push(url);
		if (!allowed) return Response.json({}, { status: 403 });
		return Response.json(url.endsWith(combined) ? { key, fields } : { changelog });
	}) as typeof fetch;
	await fillInbox();
	expect(issues.get()[key].history?.[0].id).toBe('5');
	expect(calls[1]).toEndWith('fields=status&expand=changelog');
	allowed = false;
	issues.set({ [key]: normalize({ key, fields }) });
	await fillInbox();
	expect(calls).toHaveLength(3);
	expect(issues.get()[key]).toBeUndefined();
});

test('an unsupported expansion falls back to split reads without asking for transitions', async () => {
	const calls: string[] = [];
	globalThis.fetch = (async (url: string) => {
		calls.push(url);
		if (url.endsWith(combined)) return Response.json({}, { status: 400 });
		return Response.json(url.endsWith('expand=changelog') ? { changelog } : { key, fields });
	}) as typeof fetch;
	await fillInbox();
	expect(issues.get()[key].history?.[0].id).toBe('5');
	expect(calls).toHaveLength(3);
	expect(calls.some(url => url.includes('transitions'))).toBe(false);
});

test('Inbox does not carry forward previous epic children or actions at the same status', async () => {
	const old = normalize({ key, fields, transitions: [{ id: '2', name: 'Start', to: fields.status }] });
	old.subtasks = [{ key: 'NEWS-2', summary: 'Previously visible', status: old.status, type: 'Task' }];
	issues.set({ [key]: old });
	globalThis.fetch = (async () => Response.json({
		key, changelog, fields: { ...fields, issuetype: { hierarchyLevel: 1 } }
	})) as typeof fetch;
	await fillInbox();
	const refreshed = issues.get()[key];
	expect(refreshed.detailed).toBe(created);
	expect(refreshed.subtasks).toBeUndefined();
	expect(refreshed.transitions).toBeUndefined();
});

test('Inbox reaches the next batch when both successful reads omit history', async () => {
	const keys = Array.from({ length: 21 }, (_, i) => 'NEWS-' + (i + 1));
	issues.set(Object.fromEntries(keys.map(key => [key, normalize({ key, fields })])));
	lists.set({ inbox: { keys, at: Date.now() } });
	let calls = 0;
	globalThis.fetch = (async (url: string) => {
		calls++;
		const key = url.match(/NEWS-\d+/)?.[0];
		return Response.json({ key, fields });
	}) as typeof fetch;
	await fillInbox();
	expect(calls).toBe(40);
	await fillInbox();
	expect(calls).toBe(42);
	expect(issues.get()['NEWS-21'].detailed).toBe(created);
});

test('Inbox retries paged mentions if a transient foreground failure supersedes a comment read', async () => {
	const started = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	let pages = 0;
	globalThis.fetch = (async (url: string) => {
		if (url.endsWith(combined)) return Response.json({ key, changelog, fields: { ...fields, comment: { comments: [], total: 1 } } });
		if (url.includes('/comment?')) {
			pages++;
			started.resolve();
			await release.promise;
			return Response.json({ comments: [{ id: '1', created, author, body: '[~accountid:me] review' }], total: 1 });
		}
		return Response.json({}, { status: 502 });
	}) as typeof fetch;
	const background = fillInbox();
	await started.promise;
	await open(key);
	release.resolve();
	await background;
	expect(issues.get()[key].detailed).toBeUndefined();
	expect(offline.get()).toBe(true);
	recover();
	await fillInbox();
	expect(pages).toBe(2);
	expect(issues.get()[key].detailed).toBe(created);
	expect(eventsOf(issues.get()[key], account.user).some(e => e.kind === 'mention')).toBe(true);
});

test('a denied history fallback still waits for authorized comment pages and their mentions', async () => {
	let reads = 0;
	globalThis.fetch = (async (url: string) => {
		reads++;
		if (url.endsWith(combined)) return Response.json({ key, fields: { ...fields, comment: { comments: [], total: 1 } } });
		if (url.includes('/comment?')) {
			// Let the history denial settle before this independently authorized result.
			await new Promise(resolve => setTimeout(resolve, 0));
			return Response.json({ comments: [{ id: '1', created, author, body: '[~accountid:me] review' }], total: 1 });
		}
		return Response.json({}, { status: 403 });
	}) as typeof fetch;
	await fillInbox();
	expect(eventsOf(issues.get()[key], account.user).map(e => e.kind)).toEqual(['mention']);
	expect(issues.get()[key].history).toBeUndefined();
	await fillInbox();
	expect(reads).toBe(3);
});

for (const status of [403, 404]) test(`ticket denial ${status} immediately hides downloaded Inbox comments and changes`, async () => {
	const created = new Date(Date.now() - 1000).toISOString();
	const comment = { id: '90', created, author, body: 'Visible before revocation' };
	const history = { histories: [{ ...changelog.histories[0], created }] };
	const old = normalize({ key, fields: { ...fields, comment: { comments: [comment], total: 1 } }, changelog: history });
	issues.set({ [key]: old });
	expect(inbox.get().map(e => e.kind).sort()).toEqual(['comment', 'status']);
	globalThis.fetch = (async () => Response.json({}, { status })) as typeof fetch;
	await fillInbox();
	expect(inbox.get().map(e => e.kind)).toEqual([]);
	expect(issues.get()[key]).toBeUndefined();
});

test('primary denial cleans derived data across views, guards a late pipeline and preserves drafts', async () => {
	const other = 'NEWS-2';
	const ref = { key, summary: 'Downloaded', type: 'Task', status: issues.get()[key].status };
	const draft = draftsFor(account.site, account.user.id)!;
	const before = draft.get()[key];
	draft.setKey(key, 'My local draft');
	issues.set({ ...issues.get(), [other]: { ...normalize({ key: other, fields }), parent: ref, subtasks: [ref], links: [{ id: '1', label: 'to', issue: ref }] } });
	lists.set({ ...lists.get(), mine: { keys: [other, key], at: 123 } });
	const url = 'https://git.invalid/example/-/merge_requests/1';
	linked.set({ [key]: [url] });
	pipelineEvents.set([{ key, at: new Date().toISOString(), id: 'p7', text: 'Build', kind: 'passed', who: null }]);
	expect(inboxItems.get()).toHaveLength(1);
	const started = Promise.withResolvers<void>();
	const release = Promise.withResolvers<Response>();
	globalThis.fetch = (async (input: string) => {
		if (input.includes('/gitlab/')) { started.resolve(); return release.promise; }
		return Response.json({}, { status: input.includes('changelog') ? 400 : 404 });
	}) as typeof fetch;
	const mr = loadMr(url, key);
	try {
		await started.promise;
		await fillInbox();
		expect(inboxItems.get()).toEqual([]);
		expect(unreadInbox.get()).toEqual([]);
		expect(pipelineEvents.get()).toEqual([]);
		expect(linked.get()[key]).toBeUndefined();
		expect(lists.get().mine).toEqual({ keys: [other], at: 0 });
		expect(lists.get().inbox.keys).toEqual([]);
		expect(issues.get()[other]).toMatchObject({ parent: null, subtasks: [], links: [] });
		expect(draft.get()[key]).toBe('My local draft');
	} finally {
		draft.setKey(key, before);
		release.resolve(Response.json({ title: 'Late' }));
		await mr;
	}
	expect(mrs.get()[url]).toBeUndefined();
});

test('a ticket denial during an Inbox read fences off late data but a new authorized read works', async () => {
	const started = Promise.withResolvers<void>();
	const release = Promise.withResolvers<Response>();
	globalThis.fetch = (async (input: string) => {
		if (input.includes('fields=project,security')) return Response.json({}, { status: 403 });
		if (input.endsWith(combined)) { started.resolve(); return release.promise; }
		return Response.json({ key, fields, changelog });
	}) as typeof fetch;
	const background = fillInbox();
	await started.promise;
	await expect(loadIssueAccess(account, { key, project: 'NEWS' })).rejects.toThrow(IssueAccessLost);
	release.resolve(Response.json({ key, fields, changelog }));
	await background;
	expect(issues.get()[key]).toBeUndefined();
	await open(key);
	expect(issues.get()[key].summary).toBe(fields.summary);
	expect(lists.get().inbox.keys).toEqual([]);
});

test('a stale denial cannot remove a newer session’s copy of the same key', async () => {
	const started = Promise.withResolvers<void>();
	const release = Promise.withResolvers<Response>();
	globalThis.fetch = (async () => { started.resolve(); return release.promise; }) as typeof fetch;
	const background = fillInbox();
	await started.promise;
	me.set({ ...account, sessionId: 'new' });
	const latest = normalize({ key, fields: { ...fields, summary: 'New' } });
	issues.set({ [key]: latest });
	release.resolve(Response.json({}, { status: 403 }));
	await background;
	expect(issues.get()[key]).toBe(latest);
	expect(lists.get().inbox.keys).toEqual([key]);
});

for (const projectTypeKey of ['software', 'service_desk']) test(projectTypeKey + ' scans long histories and late mentions without mixing audiences', async () => {
	const now = new Date(Date.now() - 1000).toISOString();
	const changes = Array.from({ length: 205 }, (_, i) => ({ ...changelog.histories[0], id: String(i + 1), created: now }));
	const replies = Array.from({ length: 103 }, (_, i) => ({
		id: String(i + 1), created: now, author, body: i === 102 ? '[~accountid:me] review' : 'OK',
		...(projectTypeKey === 'service_desk' && i !== 101 && { jsdPublic: i !== 102 })
	}));
	const historyOffsets: number[] = [];
	const commentOffsets: number[] = [];
	let primaryReads = 0;
	globalThis.fetch = (async (input: string, init?: RequestInit) => {
		const url = new URL(input, account.site);
		const startAt = Number(url.searchParams.get('startAt'));
		if (url.pathname.endsWith('/changelog')) {
			historyOffsets.push(startAt);
			return Response.json({ startAt, values: changes.slice(startAt, startAt + 100), total: changes.length, isLast: startAt === 200 });
		}
		if (url.pathname.endsWith('/comment')) {
			if (projectTypeKey === 'service_desk') expect(new Headers(init?.headers).has('X-Jiro-Content')).toBe(false);
			commentOffsets.push(startAt);
			return Response.json({ startAt, comments: replies.slice(startAt, startAt + 100), total: replies.length });
		}
		primaryReads++;
		expect(input).toEndWith(combined);
		return Response.json({ key, fields: {
			...fields, project: { ...fields.project, projectTypeKey }, comment: { comments: replies.slice(0, 100), total: replies.length }
		}, changelog: { histories: changes.slice(-100).reverse(), total: changes.length } });
	}) as typeof fetch;
	await fillInbox();
	await fillInbox();
	expect(primaryReads).toBe(1);
	expect(historyOffsets).toEqual([0, 100, 200]);
	expect(commentOffsets).toEqual([0, 100]);
	const ticket = issues.get()[key];
	expect(ticket.history?.map(h => h.id)).toEqual(changes.map(h => h.id));
	expect(ticket.detailed).toBe(created);
	expect(ticket.comments).toHaveLength(103);
	expect(inbox.get().filter(e => e.kind === 'mention').map(e => e.id)).toEqual(['c103']);
	if (projectTypeKey === 'service_desk') {
		expect(ticket.comments?.slice(-3).map(c => c.jsdPublic)).toEqual([true, undefined, false]);
	}
});

test('a complete Inbox expansion skips redundant comment and history calls, a foreground open still gets all fields', async () => {
	const calls: string[] = [];
	const comment = { id: '90', created, author, body: '[~accountid:me] read' };
	globalThis.fetch = (async (url: string) => {
		calls.push(url);
		if (url.includes('/comment?')) return Response.json({ comments: [comment], total: 1 });
		return Response.json({ key, changelog, fields: { ...fields, comment: { comments: [comment], total: 1 } } });
	}) as typeof fetch;
	await fillInbox();
	expect(calls).toHaveLength(1);
	expect(calls[0]).not.toContain('*all');
	expect(eventsOf(issues.get()[key], account.user).some(e => e.kind === 'mention')).toBe(true);
	await open(key);
	expect(calls.some(url => url.endsWith('?fields=*all&expand=names,schema'))).toBe(true);
	expect(calls.filter(url => url.includes('/comment?'))).toHaveLength(1);
});

for (const status of [403, 404]) test('a ' + status + ' on a later page keeps the authorized ticket and leaves it retryable', async () => {
	const comment = { id: '1', created, author, body: 'Embedded' };
	globalThis.fetch = (async (url: string) => {
		if (url.endsWith(combined)) return Response.json({
			key, changelog: { ...changelog, total: 2 }, fields: { ...fields, comment: { comments: [comment], total: 2 } }
		});
		if (url.includes('startAt=0')) return Response.json({ startAt: 0, values: changelog.histories, total: 2, comments: [comment] });
		return Response.json({}, { status });
	}) as typeof fetch;
	await fillInbox();
	expect(issues.get()[key].comments?.[0].body).toBe('Embedded');
	expect(issues.get()[key].history?.[0].id).toBe('5');
	expect(issues.get()[key].detailed).toBeUndefined();
	expect(lists.get().inbox.keys).toEqual([key]);
});

test('duplicate history IDs stop pagination without marking the issue complete', async () => {
	let reads = 0;
	globalThis.fetch = (async (url: string) => {
		if (url.endsWith(combined)) return Response.json({ key, fields, changelog: { ...changelog, total: 3 } });
		return Response.json({ startAt: reads++, values: changelog.histories, total: 3 });
	}) as typeof fetch;
	await fillInbox();
	expect(reads).toBe(2);
	expect(issues.get()[key].detailed).toBeUndefined();
});

test('unavailable history pages on twenty tickets do not starve the next Inbox item', async () => {
	const keys = Array.from({ length: 21 }, (_, i) => 'NEWS-' + (i + 1));
	issues.set(Object.fromEntries(keys.map(key => [key, normalize({ key, fields })])));
	lists.set({ inbox: { keys, at: Date.now() } });
	globalThis.fetch = (async (input: string) => {
		if (input.includes('/changelog?')) return Response.json({}, { status: 403 });
		const key = input.match(/NEWS-\d+/)?.[0];
		return Response.json({ key, fields, changelog: key === 'NEWS-21' ? changelog : { ...changelog, total: 3 } });
	}) as typeof fetch;
	await fillInbox();
	expect(issues.get()['NEWS-21'].detailed).toBeUndefined();
	await fillInbox();
	expect(issues.get()['NEWS-21'].detailed).toBe(created);
	expect(issues.get()[key].detailed).toBeUndefined();
});

test('denial removes old text and links from undo, including a running bulk edit', async () => {
	const old = undos.get();
	const other = 'NEWS-2';
	const ref = { key, summary: 'Old', type: 'Task', status: issues.get()[key].status };
	const keep = { do: 'rename' as const, key: other, summary: 'Keep' };
	undos.set([]);
	try {
		remember(key, 'Old', { do: 'describe', key, description: 'Old' });
		remember(other, 'Link', { do: 'link', key: other, issue: ref, label: 'to' });
		remember(other, 'Batch', { do: 'all', steps: [keep, { do: 'all', steps: [{ do: 'rename', key, summary: 'Old' }] }] });
		globalThis.fetch = (async () => Response.json({}, { status: 403 })) as typeof fetch;
		await each([key], async () => {
			remember(key, 'Old', { do: 'rename', key, summary: 'Old' });
			remember(other, 'Keep', keep);
			await fillInbox();
		});
		expect(undos.get().map(u => u.step)).toEqual([{ do: 'all', steps: [keep] }, { do: 'all', steps: [keep] }]);
	} finally { undos.set(old); }
});

test('a late detail cannot put a withdrawn mention back into Inbox, even in the same login', async () => {
	const started = Promise.withResolvers<void>();
	const release = Promise.withResolvers<Response>();
	const note = { id: '1', author, created: new Date().toISOString(), jsdPublic: false, body: '[~accountid:me] Confidential' };
	const raw = { key, fields: { ...fields, comment: { comments: [note], total: 1 } }, changelog };
	globalThis.fetch = (async () => { started.resolve(); return release.promise; }) as typeof fetch;
	const original = issues.get()[key];
	const pending = fillInbox();
	await started.promise;
	suspendCommentAccess();
	release.resolve(Response.json(raw));
	await pending;
	expect(issues.get()[key]).toBe(original);
	expect(inbox.get()).toEqual([]);
});

test('a refused field edit rolls back that field without reviving comments replaced by a fresh detail', async () => {
	const note = { id: '1', author, created, body: 'Private', visibility: { type: 'role', value: 'Staff' } };
	issues.set({ [key]: normalize({ key, fields: { ...fields, comment: { comments: [note], total: 1 } } }) });
	const started = Promise.withResolvers<void>();
	const release = Promise.withResolvers<Response>();
	globalThis.fetch = (async () => { started.resolve(); return release.promise; }) as typeof fetch;
	const change = rename(key, 'Proposed');
	await started.promise;
	issues.set({ [key]: { ...issues.get()[key], comments: [] } });
	release.resolve(Response.json({}, { status: 403 }));
	await expect(change).rejects.toThrow();
	expect(issues.get()[key].summary).toBe(fields.summary);
	expect(issues.get()[key].comments).toEqual([]);
});

test('a late refused deletion cannot restore the only restricted reply after a recheck', async () => {
	const note = { id: '1', author, created, body: 'Private', visibility: { type: 'role', value: 'Staff' } };
	const item = normalize({ key, fields: { ...fields, comment: { comments: [note], total: 1 } } });
	issues.set({ [key]: item });
	const started = Promise.withResolvers<void>();
	const release = Promise.withResolvers<Response>();
	globalThis.fetch = (async (_: string, init: RequestInit) => {
		if (init.method !== 'DELETE') return Response.json({ key, fields });
		started.resolve();
		return release.promise;
	}) as typeof fetch;
	const deletion = deleteComment(key, '1');
	await started.promise;
	expect(issues.get()[key].comments).toEqual([]);
	suspendCommentAccess('NEWS');
	release.resolve(Response.json({}, { status: 403 }));
	await expect(deletion).rejects.toThrow();
	expect(issues.get()[key].comments).toEqual([]);
});

test('withhold only unverified replies, keeping pending work, public replies and other spaces', async () => {
	const reply = { created: new Date().toISOString(), author, body: '[~accountid:me] Check' };
	const comments = [{ ...reply, id: '1', jsdPublic: false }, { ...reply, id: '2' },
		{ ...reply, id: '3', jsdPublic: true }, { ...reply, id: '4', jsdPublic: true, visibility: { type: 'role' } }];
	const item = normalize({ key, fields: { ...fields, project: { key: 'NEWS', projectTypeKey: 'service_desk' },
		comment: { comments, total: comments.length } }, changelog });
	item.detailed = item.updated;
	const draft = { ...item.comments![0], id: 'pending', pending: true };
	item.comments!.push(draft);
	issues.set({ [key]: item });
	expect(inbox.get().filter(e => e.kind === 'mention')).toHaveLength(4);
	expect(suspendCommentAccess('ELSE')).toBe(false);
	expect(issues.get()[key]).toBe(item);
	expect(suspendCommentAccess('NEWS')).toBe(true);
	const clean = issues.get()[key];
	expect(clean.comments).toEqual([item.comments![2], draft]);
	expect(clean.history).toBe(item.history);
	expect(clean.detailed).toBeUndefined();
	expect(inbox.get().filter(e => e.kind === 'mention').map(e => e.id)).toEqual(['c3']);
	expect(suspendCommentAccess()).toBe(false);
});

test('minimized system notifications contain no Jira content or tag and cannot open a retired event', async () => {
	const names = ['document', 'Notification', 'focus', 'localStorage'] as const;
	const before = names.map(name => Object.getOwnPropertyDescriptor(globalThis, name));
	const shown: { title: string; options: NotificationOptions; onclick?: () => void }[] = [];
	class Stub {
		static permission = 'granted';
		constructor(public title: string, public options: NotificationOptions) { shown.push(this); }
		close() {}
	}
	let opened = 0;
	let stop: (() => void) | undefined;
	try {
		for (const [i, value] of [{ hidden: true }, Stub, () => {}, { getItem: () => null }].entries())
			Object.defineProperty(globalThis, names[i], { configurable: true, value });
		db.verified('minimize');
		stop = notifyInbox(() => opened++);
		const note = { id: '1', author, created: new Date(Date.now() + 1000).toISOString(),
			jsdPublic: false, body: '[~accountid:me] Confidential' };
		issues.set({ [key]: normalize({ key, fields: { ...fields, comment: { comments: [note], total: 1 } } }) });
		expect(shown).toHaveLength(1);
		expect(shown[0].title).toBe('Jiro');
		expect(shown[0].options).toEqual({ body: 'You have a new notification.' });
		issues.set({});
		shown[0].onclick!();
		expect(opened).toBe(0);
	} finally {
		stop?.();
		db.verified('allow');
		names.forEach((name, i) => before[i] ? Object.defineProperty(globalThis, name, before[i]!) : Reflect.deleteProperty(globalThis, name));
	}
});
