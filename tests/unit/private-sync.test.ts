import { afterEach, beforeEach, expect, test } from 'bun:test';
import { me } from '#lib/modules/session/model/session.model.ts';
import { cloudPreference, currentCloud, preferenceLimit } from '#lib/modules/views/model/cloud-preference.ts';
import { fresh, lookInboxIssue } from '#lib/modules/views/model/inbox.model.ts';
import { issues, seen } from '#lib/modules/issue/model/issue.model.ts';
import type { Issue } from '#lib/shared/jira/api.ts';
import {
	inboxSince, loadPersonalSettings, readHistory, readThrough, setManualUnread, settingsStatus,
	setSidebarSort, sidebarSettings
} from '#lib/modules/views/model/personal-settings.model.ts';
import { personalSync } from '#lib/shared/cache-policy.ts';
import { decodeHistory, PRIVATE_LIMIT, validPreference } from '#lib/shared/jira/personal-preferences.ts';
import { decodeGroups, emptyGroups, encodeGroups } from '#lib/shared/jira/favorite-groups.ts';

const user = { user: { id: 'one', name: 'Viewer' }, site: 'https://demo.invalid', sessionId: 'first', kind: 'cloud', oauth: true } as const;
const original = { fetch, user: me.get(), since: inboxSince.get(), sync: personalSync.get() };
const values = new Map<string, { revision: string; value: string }>();
const legacy: string[] = [];
const writes: string[] = [];
let race: (() => void) | undefined;
let status = 200;

beforeEach(() => {
	me.set(user);
	personalSync.set(true);
	legacy.length = writes.length = 0;
	values.clear();
	race = undefined;
	status = 200;
	globalThis.fetch = (async (url: string, init: RequestInit) => {
		const headers = new Headers(init.headers);
		expect(headers.get('X-Jiro-Session')).toBe(me.get()!.sessionId!);
		expect(init.cache).toBe('no-store');
		if (url !== '/api/personal-settings') {
			const key = new URL(url, user.site).searchParams.get('key')!;
			expect(init.method).toBe('GET');
			legacy.push(key);
			if (key === 'jiro.settings.v1') return Response.json({ Spaces: 'used' });
			return new Response(null, { status: 404 });
		}
		if (status !== 200) return new Response(null, { status });
		const key = headers.get('X-Jiro-Preference')!;
		if (init.method === 'GET') return Response.json(values.get(key) ?? { revision: null, value: null });
		expect(init.method).toBe('PUT');
		writes.push(key);
		const { revision, value } = JSON.parse(String(init.body));
		expect(validPreference(key as Parameters<typeof validPreference>[0], value)).toBe(true);
		race?.();
		if (revision !== (values.get(key)?.revision ?? null)) return new Response(null, { status: 409 });
		const next = crypto.randomUUID();
		values.set(key, { revision: next, value });
		return Response.json({ revision: next });
	}) as typeof fetch;
});
afterEach(() => {
	globalThis.fetch = original.fetch;
	me.set(original.user);
	inboxSince.set(original.since);
	personalSync.set(original.sync);
});

async function settled() {
	for (let tries = 0; tries < 50 && settingsStatus.get().busy && !settingsStatus.get().failure; tries++) await Bun.sleep(1);
	expect(settingsStatus.get().failure).toBeUndefined();
	expect(settingsStatus.get().busy).toBe(false);
}

test('first write seeds from Jira, then replays the edit on a concurrent device change', async () => {
	setSidebarSort('Views', 'personal');
	await settled();
	expect(JSON.parse(values.get('sidebar')!.value)).toEqual({ Spaces: 'used', Views: 'personal' });
	race = () => {
		race = undefined;
		values.set('sidebar', { revision: 'other', value: JSON.stringify({ Spaces: 'changed', Views: 'personal' }) });
	};
	setSidebarSort('Boards', 'name');
	await settled();
	expect(sidebarSettings.get()).toEqual({ Spaces: 'changed', Views: 'personal', Boards: 'name' });
	expect(writes).toEqual(['sidebar', 'sidebar', 'sidebar']);
	expect(legacy).toEqual(['jiro.settings.v1']);
});

test('a later installation inherits the original boundary, explicit unread and only confirmed read times', async () => {
	const now = Date.now();
	const since = now - 86_400_000;
	inboxSince.set(since);
	await loadPersonalSettings();
	await settled();
	readThrough('DEMO-1', now - 1000);
	readThrough('DEMO-1', now - 5000);
	readThrough('DEMO-2', now - 5000);
	const event = { key: 'DEMO-1', id: 'c1', at: new Date(now - 1000).toISOString(), who: null, kind: 'comment', text: 'not stored' } as const;
	setManualUnread('DEMO-2', event);
	await settled();
	expect(writes.filter(key => key === 'read')).toHaveLength(2);
	me.set({ ...user, sessionId: 'second' });
	inboxSince.set(now);
	await loadPersonalSettings();
	await settled();
	expect(readHistory.get()).toEqual({ since, through: { 'DEMO-1': now - 1000, 'DEMO-2': now - 5000 } });
	expect(fresh({}, event)).toBe(false);
	expect(fresh({}, { ...event, id: 'c2', at: new Date(now - 500).toISOString() })).toBe(true);
	expect(fresh({}, { ...event, key: 'DEMO-2', at: new Date(now - 5000).toISOString() })).toBe(true);
	expect(legacy).not.toContain('jiro.settings.v1.read');
	expect(values.get('read')!.value).not.toContain(event.text);
});

test('opening a deep link records visible activity even while the Inbox list is still loading', async () => {
	const now = Date.now();
	const saved = { issues: issues.get(), seen: seen.get() };
	const issue = {
		key: 'DEMO-901', updated: new Date(now).toISOString(),
		comments: [{ id: '90', created: new Date(now - 5000).toISOString(), author: { id: 'guest' }, body: 'visible' }]
	} as Issue;
	try {
		inboxSince.set(now - 120000);
		await loadPersonalSettings();
		await settled();
		issues.set({ [issue.key]: issue });
		lookInboxIssue(issue);
		await settled();
		expect(decodeHistory(values.get('read')!.value).through).toEqual({ 'DEMO-901': now - 5000 });
	} finally {
		issues.set(saved.issues);
		seen.set(saved.seen);
	}
});

test('invalid reads and failed writes never substitute a stale provider copy or cross a session change', async () => {
	const remote = cloudPreference('favorites', emptyGroups, decodeGroups, groups => encodeGroups(groups, preferenceLimit()));
	status = 503;
	await expect(remote.read(user)).rejects.toThrow('503');
	await expect(remote.change(user, items => items)).rejects.toThrow('503');
	expect(legacy).toEqual([]);
	status = 200;
	const pending = remote.change(user, items => items);
	me.set({ ...user, oauth: false });
	expect(currentCloud(user)).toBe(false);
	await expect(pending).rejects.toThrow();
	expect(writes).toEqual([]);
});

test('large personal pin lists use one private value, and history excludes old activity or other fields', async () => {
	const remote = cloudPreference('favorites', emptyGroups, decodeGroups, groups => encodeGroups(groups, preferenceLimit()));
	const pins = [{ name: '', ids: Array.from({ length: 950 }, (_, i) => 'i-DEMO-' + (i + 1)) }];
	expect(preferenceLimit()).toBe(PRIVATE_LIMIT);
	await remote.change(user, () => pins);
	expect(await remote.read(user)).toEqual(pins);
	expect(writes).toEqual(['favorites']);
	expect(legacy).toEqual(['jiro.favorites.v1']);
	expect(decodeHistory(JSON.stringify({ since: 1, through: { 'DEMO-1': 2 } })).through).toEqual({});
	expect(validPreference('read', '{"since":1,"through":{},"text":"deny"}')).toBe(false);
	expect(validPreference('sidebar', '{"ViewsOrder":["p-SD"]}')).toBe(false);
});
