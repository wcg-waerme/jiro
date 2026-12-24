import { afterEach, beforeEach, expect, test } from 'bun:test';
import { issues, sprintField } from '#lib/modules/issue/model/issue.model.ts';
import { hideOnDenial } from '#lib/modules/issue/model/issue-reads.ts';
import { JiraError } from '#lib/shared/jira/api.ts';
import { me } from '#lib/modules/session/model/session.model.ts';
import { BUILTIN, catalog, drafts, editFilter, extent, INBOX, invalidate, lists, loadSpaces, sync, syncInitial, syncing, teamField, warm } from '#lib/modules/views/model/index.ts';

const recent = BUILTIN[2];
const account = { site: 'https://sandbox.invalid', kind: 'cloud' as const, oauth: true as const, sessionId: 'original', user: { id: 'me', name: 'Me' } };
let restore: () => void;
let searches: number;
let fields: number;
const result = (key = 'ABC-1') => ({ issues: [{ key, fields: { summary: key, updated: 't', project: { key: 'ABC' }, status: { name: 'Open' } } }] });

beforeEach(() => {
	const old = { fetch, me: me.get(), issues: issues.get(), lists: lists.get(), drafts: drafts.get(),
		catalog: catalog.get(), extent: extent.get(), team: teamField.get(), sprint: sprintField.get() };
	restore = () => {
		globalThis.fetch = old.fetch;
		me.set(old.me);
		issues.set(old.issues);
		lists.set(old.lists);
		drafts.set(old.drafts);
		catalog.set(old.catalog);
		extent.set(old.extent);
		teamField.set(old.team);
		sprintField.set(old.sprint);
	};
	me.set(account);
	lists.set({});
	issues.set({});
	drafts.set({});
	extent.set({});
	teamField.set(undefined);
	sprintField.set(undefined);
	searches = fields = 0;
	globalThis.fetch = (async (input: string) => {
		if (input.includes('/search/jql')) { searches++; return Response.json(result()); }
		fields++;
		return Response.json([]);
	}) as typeof fetch;
});
afterEach(() => restore());

test('Recent and Inbox request one list in a single action, an explicit refresh sends a new request', async () => {
	const first = syncInitial(recent);
	expect(sync(INBOX)).toBe(first);
	await first;
	expect(searches).toBe(1);
	expect(lists.get().inbox.keys).toEqual(['ABC-1']);
	expect(lists.get().recent.keys).toEqual(['ABC-1']);
	await sync(INBOX, true);
	expect(searches).toBe(2);
	expect(syncing.get()).toEqual([]);
});

test('different queries and reaches keep separate slots, field discovery only joins while in flight', async () => {
	drafts.set({ recent: { name: 'Recent', text: 'project = TEST', original: recent.jql } });
	await Promise.all([syncInitial(INBOX), sync({ ...recent, jql: 'project = TEST' })]);
	expect(searches).toBe(2);
	expect(fields).toBe(1);
	drafts.set({});
	extent.set({ inbox: 6000 });
	lists.set({});
	await syncInitial(recent);
	expect(lists.get().inbox).toBeUndefined();
});

test('invalidating one recipient while a query is pending preserves only the other', async () => {
	const first = syncInitial(recent);
	invalidate(recent.id);
	await first;
	expect(lists.get().recent).toBeUndefined();
	expect(lists.get().inbox.keys).toEqual(['ABC-1']);
	expect(syncing.get()).toEqual([]);
});

for (const change of ['session', 'access']) test('mid-query ' + change + ' change fences pages and accepts a fresh request', async () => {
	const started = Promise.withResolvers<void>();
	const release = Promise.withResolvers<Response>();
	globalThis.fetch = (async (input: string) => {
		if (!input.includes('/search/jql')) return Response.json([]);
		searches++;
		if (searches === 1) { started.resolve(); return release.promise; }
		return Response.json(result('ABC-2'));
	}) as typeof fetch;
	const request = syncInitial(recent);
	await started.promise;
	if (change === 'session') me.set({ ...account, sessionId: 'new' });
	else hideOnDenial('ABC-1', new JiraError('Denied', 403));
	await syncInitial(INBOX);
	release.resolve(Response.json({ ...result(), nextPageToken: 'next' }));
	await request;
	expect(searches).toBe(2);
	expect(issues.get()['ABC-1']).toBeUndefined();
	expect(lists.get().inbox.keys).toEqual(['ABC-2']);
	expect(lists.get().recent.keys).toEqual(['ABC-2']);
	expect(syncing.get()).toEqual([]);
});

test('warming never restores the old query of a view edited while an earlier slot was pending', async () => {
	const started = Promise.withResolvers<void>();
	const release = Promise.withResolvers<Response>();
	globalThis.fetch = (async (input: string, init: RequestInit) => {
		if (!input.includes('/search/jql')) return Response.json([]);
		const { jql } = JSON.parse(String(init.body));
		if (jql === BUILTIN[0].jql) { started.resolve(); return release.promise; }
		if (jql === INBOX.jql) me.set(null); // stop before discovery
		return Response.json(result(jql === 'project = TEST' ? 'ABC-2' : 'ABC-1'));
	}) as typeof fetch;
	const pending = warm();
	await started.promise;
	await editFilter(recent, 'project = TEST');
	expect(lists.get().recent.keys).toEqual(['ABC-2']);
	release.resolve(Response.json(result()));
	await pending;
	expect(lists.get().recent?.keys).toEqual(['ABC-2']);
});

test('the next login cannot inherit a pending space directory error or freshness marker', async () => {
	const old = Promise.withResolvers<Response>();
	const next = Promise.withResolvers<Response>();
	let reads = 0;
	globalThis.fetch = (async () => {
		reads++;
		return reads === 1 ? old.promise : reads === 2 ? next.promise : Response.json({ values: [] });
	}) as typeof fetch;
	const initial = loadSpaces(true)?.catch((e) => e.status);
	me.set({ ...account, sessionId: 'next' });
	const current = loadSpaces();
	old.resolve(Response.json({}, { status: 401 }));
	expect(await initial).toBe(401);
	expect(current).toBe(loadSpaces());
	next.resolve(Response.json({ values: [{ key: 'ABC', name: 'Test' }], isLast: true }));
	await current;
	expect(reads).toBe(2);
	expect(catalog.get()?.projects[0]?.key).toBe('ABC');
	expect(loadSpaces()).toBeUndefined();
	me.set({ ...account, sessionId: 'third' });
	await loadSpaces();
	expect(reads).toBe(3);
});
