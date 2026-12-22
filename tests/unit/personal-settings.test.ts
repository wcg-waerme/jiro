import { afterEach, beforeEach, expect, test } from 'bun:test';
import type { Issue, View } from '#lib/shared/jira/api.ts';
import { me } from '#lib/modules/session/model/session.model.ts';
import { observeSharing } from '#lib/modules/views/model/view-sharing.ts';
import { displays, loadDisplay, setDisplay } from '#lib/modules/views/model/display.model.ts';
import {
	loadPersonalSettings, manualUnread, setManualUnread, inboxDisplay, setInboxDisplay, retrySettings, settingsStatus,
	sidebarSettings, sortOf, setSidebarSort, visitDestination
} from '#lib/modules/views/model/personal-settings.model.ts';
import { byActivity, lastChanges } from '#lib/modules/views/model/sidebar.ts';
import { INBOX_WINDOW_MS } from '#lib/modules/views/model/inbox-triage.model.ts';
import { updateLocks } from '#lib/shared/helpers/update-lock.ts';

const account = { site: 'https://demo.invalid', user: { id: '1', name: 'User' }, sessionId: 'original', kind: 'cloud' } as const;
const original = { fetch, me: me.get() };
const root = 'jiro.settings.v1';
const remote = new Map<string, string>();
let writes: string[];
let reject = '';
beforeEach(() => {
	me.set(account);
	reject = '';
	writes = [];
	remote.clear();
	globalThis.fetch = (async (url: string, init: RequestInit) => {
		const key = new URL(url, account.site).searchParams.get('key')!;
		expect(key.startsWith(root)).toBe(true);
		expect(init.cache).toBe('no-store');
		expect(new Headers(init.headers).get('X-Jiro-Session')).toBe(me.get()!.sessionId!);
		if (init.method === 'GET') return remote.has(key) ? new Response(remote.get(key)) : new Response(null, { status: 404 });
		if (init.method === 'DELETE') {
			remote.delete(key);
			return new Response(null, { status: 204 });
		}
		expect(init.method).toBe('PUT');
		expect(new Headers(init.headers).get('Content-Type')).toBe('text/plain');
		const value = String(init.body);
		expect(value.length).toBeLessThanOrEqual(255);
		if (reject && key.endsWith(reject)) return new Response(null, { status: 403 });
		writes.push(key);
		remote.set(key, value);
		return new Response(null, { status: 204 });
	}) as typeof fetch;
});
afterEach(() => {
	globalThis.fetch = original.fetch;
	me.set(original.me);
});

async function settled() {
	if (settingsStatus.get().busy && !settingsStatus.get().failure) {
		await new Promise<void>((done) => {
			const stop = settingsStatus.listen(({ busy, failure }) => {
				if (busy && !failure) return;
				stop();
				done();
			});
		});
	}
	return settingsStatus.get().failure?.error;
}

test('recently changed uses the newest known issue, including spaces, folders and alphabetical ties', () => {
	const issues = Object.fromEntries(['D-1', 'A-1', 'D-2'].map((key, i) => [key, {
		key, project: { key: key[0] }, updated: `2026-01-0${i + 1}T12:00:00Z`
	} as Issue]));
	const lists = { 'f-1': { keys: ['D-1', 'D-2'] }, 'b-2': { keys: ['MISSING-1', 'A-1'] } };
	const changed = lastChanges(issues, lists);
	const views = ['f-1', 'b-2', 'p-D', 'i-A-1', 'f-10', 'f-4'].map((id) => ({ id, name: id, jql: '' } as View));
	const sort = byActivity('changed', [], changed);
	expect(views.toSorted(sort.view).map((v) => v.id)).toEqual(['f-1', 'p-D', 'b-2', 'i-A-1', 'f-4', 'f-10']);
	expect(sort.folder({ name: 'Zulu', ids: ['f-1'] }, { name: 'Alpha', ids: ['b-2'] })).toBeLessThan(0);
	const used = byActivity('used', ['b-2', 'i-A-1'], changed);
	expect(views.toSorted(used.view).slice(0, 2).map((v) => v.id)).toEqual(['b-2', 'i-A-1']);
});

test('manual favorites remain the default and only valid destinations sync when recency is enabled', async () => {
	await loadPersonalSettings();
	expect(sortOf('Favorites', sidebarSettings.get())).toBe('personal');
	expect(sortOf('Spaces', sidebarSettings.get())).toBe('name');
	visitDestination('p-A');
	visitDestination('f-2');
	visitDestination('mine?jql=bad');
	expect(writes).toEqual([]);
	setSidebarSort('Views', 'used');
	setSidebarSort('Favorites', 'name');
	visitDestination('p-A');
	expect(await settled()).toBeUndefined();
	expect(JSON.parse(remote.get(root)!)).toEqual({ Views: 'used', Favorites: 'name', recent: ['p-A', 'f-2'] });
	expect(writes).toEqual([root]);
});

test('layout changes merge with a late read, preserve other views and never write filter text', async () => {
	observeSharing(account, ['42', '99'].map((id) => ({ id, sharePermissions: [], editPermissions: [] })));
	const key = root + '.view.f-42';
	remote.set(key, JSON.stringify({ mode: 'board', order: 'due', direction: 'desc' }));
	const stale = Promise.withResolvers<Response>();
	const normal = fetch;
	globalThis.fetch = (() => stale.promise) as typeof fetch;
	const load = loadDisplay('f-42');
	globalThis.fetch = normal;
	setDisplay('f-42', { order: 'priority', group: 'reporter', subgroup: 'team', boardSubgroup: 'type' });
	setDisplay('f-42', { hierarchy: true, outside: true, mrs: false, show: ['key'] });
	setDisplay('f-99', { mode: 'timeline' });
	setDisplay('mine?jql=bad', { mode: 'board' });
	expect(await settled()).toBeUndefined();
	stale.resolve(new Response('{"mode":"list"}'));
	await load;
	const expected = { mode: 'board', order: 'priority', group: 'reporter', subgroup: 'team', boardSubgroup: 'type', hierarchy: true, outside: true, mrs: false, show: ['key'] };
	expect(displays.get()['f-42']).toEqual(expected);
	expect(JSON.parse(remote.get(key)!)).toEqual(expected);
	expect([...remote.keys()]).toHaveLength(2);
	me.set({ ...account, sessionId: 'next', user: { id: '2', name: 'Someone else' } });
	expect(displays.get()['f-42']).toBeUndefined();
	expect(displays.get()['f-99']).toBeUndefined();
});

test('a later Inbox click stays visible during a slow write and a retry preserves unrelated changes', async () => {
	const key = root + '.inbox';
	const entered = Promise.withResolvers<void>();
	const paused = Promise.withResolvers<void>();
	const normal = fetch;
	globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
		if (args[1]?.method === 'PUT') {
			entered.resolve();
			await paused.promise;
		}
		return normal(...args);
	}) as typeof fetch;
	setInboxDisplay({ priorityBadge: true });
	await entered.promise;
	setInboxDisplay({ include: ['comment', 'mention'] });
	setInboxDisplay({ group: 'space', oldest: true, show: ['key'], unreadFirst: true });
	expect(inboxDisplay.get().group).toBe('space');
	paused.resolve();
	expect(await settled()).toBeUndefined();
	expect(writes).toEqual([key, key]);
	expect(JSON.parse(remote.get(key)!)).toMatchObject({ priorityBadge: true, group: 'space', include: ['comment', 'mention'], unreadFirst: true });
	reject = '.inbox';
	setInboxDisplay({ priority: false });
	expect(await settled()).toContain('403');
	expect(inboxDisplay.get().priority).toBe(false);
	const existing = JSON.parse(remote.get(key)!);
	expect(existing.priority).toBeUndefined();
	remote.set(key, JSON.stringify({ ...existing, oldest: false }));
	reject = '';
	retrySettings();
	expect(await settled()).toBeUndefined();
	expect(JSON.parse(remote.get(key)!)).toMatchObject({ priority: false, oldest: false, priorityBadge: true });
});

test('manual unread survives a failed multipart update, expires by event time and clears in one batch', async () => {
	const key = root + '.unread';
	const at = new Date().toISOString();
	const event = { id: 'c123', at, text: 'Private text', who: { name: 'Private name' } };
	remote.set(key, 'A-1:c99~' + (Date.now() - INBOX_WINDOW_MS - 1).toString(36));
	await loadPersonalSettings();
	expect(manualUnread.get()).toEqual({});
	const ids = Array.from({ length: 60 }, (_, i) => 'DEMO-' + (i + 1));
	for (const issue of ids) setManualUnread(issue, event);
	expect(await settled()).toBeUndefined();
	expect(remote.get(key)).toStartWith('parts:');
	expect([...remote.values()].join('')).not.toContain('Private');
	const snapshot = new Map(remote);
	reject = '.1';
	setManualUnread('A-2', event);
	expect(await settled()).toContain('403');
	expect(remote).toEqual(snapshot);
	reject = '';
	retrySettings();
	expect(await settled()).toBeUndefined();
	me.set(null);
	expect(manualUnread.get()).toEqual({});
	me.set(account);
	await loadPersonalSettings();
	expect(Object.keys(manualUnread.get())).toHaveLength(61);
	writes.length = 0;
	for (const issue of [...ids, 'A-2']) setManualUnread(issue);
	expect(await settled()).toBeUndefined();
	expect(writes).toEqual([key]);
	expect(remote.get(key)).toBe('-');
	expect(updateLocks.get()).toBe(0);
});

test('malformed preferences, including newer unknown fields, are left untouched', async () => {
	const key = root + '.view.mine';
	for (const data of [{ query: 'private' }, { show: ['__proto__'] }, { mode: 'untrusted' }, { group: 'toString' }]) {
		remote.set(key, JSON.stringify(data));
		await loadDisplay('mine');
		expect(settingsStatus.get().failure?.error).toContain('Invalid');
	}
	setDisplay('mine', { group: 'status' });
	expect(await settled()).toContain('Invalid');
	expect(writes).toHaveLength(0);
});

test('changing one display chip preserves other choices changed on another device', async () => {
	remote.set(root + '.inbox', JSON.stringify({ include: ['mention', 'passed'] }));
	remote.set(root + '.view.mine', JSON.stringify({ show: ['key', 'labels'] }));
	setInboxDisplay({ include: [...inboxDisplay.get().include, 'comment'] });
	setDisplay('mine', { show: ['key', 'assignee'] }, ['key', 'priority', 'assignee']);
	expect(await settled()).toBeUndefined();
	expect(inboxDisplay.get().include).toEqual(['mention', 'passed', 'comment']);
	expect(displays.get().mine.show).toEqual(['key', 'labels']);
});

test('overfull unread marks fail visibly before staging any parts and recover when space is freed', async () => {
	const at = new Date().toISOString();
	const ids = Array.from({ length: 225 }, (_, i) => 'MARK-' + (i + 1));
	for (const issue of ids) setManualUnread(issue, { id: 'h123', at });
	expect(await settled()).toContain('too large');
	expect(writes).toHaveLength(0);
	for (const issue of ids.slice(1)) setManualUnread(issue);
	expect(await settled()).toBeUndefined();
	expect(remote.get(root + '.unread')).toStartWith('MARK-1:h123~');
});

test('a session switch cancels queued edits and Server never requests personal Cloud settings', async () => {
	setSidebarSort('Spaces', 'used');
	me.set({ ...account, kind: 'server' });
	await loadPersonalSettings();
	await loadDisplay('mine');
	setInboxDisplay({ priority: false });
	expect(writes).toEqual([]);
	expect(sidebarSettings.get()).toEqual({});
	expect(settingsStatus.get().busy).toBe(false);
});
