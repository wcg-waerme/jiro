import { afterEach, beforeEach, expect, test } from 'bun:test';
import { normalize } from '#lib/shared/jira/api.ts';
import { error, me, offline } from '#lib/modules/session/model/session.model.ts';
import { eventsOf } from '#lib/modules/issue/model/events.ts';
import { issues, open, seen } from '#lib/modules/issue/model/issue.model.ts';
import { fillInbox } from '#lib/modules/views/model/inbox.model.ts';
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
const combined = 'api/3/issue/NEWS-1?fields=*all&expand=names,schema,changelog';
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
	expect(issues.get()[key].history).toBeUndefined();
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

test('Inbox retries paged mentions if a failed foreground open supersedes a comment read', async () => {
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
		return Response.json({}, { status: 403 });
	}) as typeof fetch;
	const background = fillInbox();
	await started.promise;
	await open(key);
	release.resolve();
	await background;
	expect(issues.get()[key].detailed).toBeUndefined();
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
