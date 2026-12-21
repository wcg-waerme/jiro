import { afterEach, beforeEach, expect, test } from 'bun:test';
import { me } from '#lib/modules/session/model/session.model.ts';
import { INBOX_WINDOW_MS, canTriage, inboxTriage, loadTriage, setInboxTriage, triageError } from '#lib/modules/views/model/inbox-triage.model.ts';
import { updateLocks } from '#lib/shared/helpers/update-lock.ts';

const account = { site: 'https://demo.invalid', user: { id: '1', name: 'User' }, sessionId: 'original', kind: 'cloud' } as const;
const now = Date.now();
const dismissedAt = new Date(now).toISOString();
const snoozedUntil = new Date(now + 3600_000).toISOString();
const dismissed = now.toString(36);
const until = (now + 3600_000).toString(36);

let original: { fetch: typeof fetch; me: ReturnType<typeof me.get> };
let remote: string | null;
let refused: number;
let calls: RequestInit[];
beforeEach(() => {
	original = { fetch, me: me.get() };
	me.set(account);
	remote = null;
	refused = 0;
	calls = [];
	const parts = new Map<string, string>();
	globalThis.fetch = (async (url: string, init: RequestInit) => {
		calls.push(init);
		expect(url).toMatch(/\/api\/3\/mypreferences\?key=jiro\.inbox\.v1(\.[a-f0-9-]{36}\.\d+)?$/);
		expect(init.cache).toBe('no-store');
		const headers = new Headers(init.headers);
		expect(headers.get('X-Jiro-Session')).toBe(account.sessionId);
		if (!url.endsWith('v1')) {
			if (init.method === 'GET') return new Response(parts.get(url), { status: parts.has(url) ? 200 : 404 });
			if (init.method === 'DELETE') parts.delete(url);
			else {
				expect(String(init.body).length).toBeLessThanOrEqual(255);
				if (refused) return new Response(null, { status: refused });
				parts.set(url, String(init.body));
			}
			return new Response(null, { status: 204 });
		}
		if (init.method === 'GET') return new Response(remote, { status: remote === null ? 404 : 200 });
		expect(init.method).toBe('PUT');
		expect(headers.get('Content-Type')).toBe('text/plain');
		if (refused) return new Response(null, { status: refused });
		remote = String(init.body);
		return new Response(null, { status: 204 });
	}) as typeof fetch;
});
afterEach(() => {
	globalThis.fetch = original.fetch;
	me.set(original.me);
});

test('a Cloud preference keeps only issue keys and exact instants through snooze, dismiss, reload and restore', async () => {
	await loadTriage();
	expect(canTriage.get()).toBe(true);
	const entry = { dismissedAt, snoozedUntil, summary: 'Never stored' };
	await setInboxTriage('DEMO-1', entry);
	expect(remote).toBe(`DEMO-1:${dismissed}~${until}`);
	expect(calls.map((r) => r.method)).toEqual(['GET', 'GET', 'PUT']);
	me.set({ ...account, user: { ...account.user, name: 'New name' } });
	expect(canTriage.get()).toBe(true);
	me.set(null);
	expect(inboxTriage.get()).toEqual({});
	me.set(account);
	await loadTriage();
	expect(inboxTriage.get()).toEqual({ 'DEMO-1': { dismissedAt, snoozedUntil } });
	await setInboxTriage('DEMO-1', null);
	await loadTriage();
	expect(remote).toBe('-');
	expect(inboxTriage.get()).toEqual({});
});

test('re-reading Jira preserves other issues, prunes expired fields and refuses a stale restore', async () => {
	const old = (now - INBOX_WINDOW_MS - 1).toString(36);
	remote = `A-1:${old}~${until},A-2:${dismissed}~${old},A-3:${old}`;
	await loadTriage();
	expect(inboxTriage.get()).toEqual({ 'A-1': { snoozedUntil }, 'A-2': { dismissedAt } });
	remote += `,A-4:${dismissed}`;
	await setInboxTriage('A-1', null);
	expect(remote).toBe(`A-2:${dismissed},A-4:${dismissed}`);
	remote = `A-2~${until}`;
	await expect(setInboxTriage('A-2', null)).rejects.toThrow('changed elsewhere');
	expect(remote).toBe(`A-2~${until}`);
	expect(inboxTriage.get()).toEqual({ 'A-2': { snoozedUntil } });
});

test('a refresh while an action menu is open cannot silently replace a newer snooze', async () => {
	await loadTriage();
	const before = inboxTriage.get()['A-1'] ?? null;
	remote = `A-1~${until}`;
	await loadTriage();
	await expect(setInboxTriage('A-1', { dismissedAt }, before)).rejects.toThrow('changed elsewhere');
	expect(calls.some((r) => r.method === 'PUT')).toBe(false);
	expect(inboxTriage.get()['A-1']).toEqual({ snoozedUntil });
});

test('a full legacy Inbox rolls over into parts only after all writes succeed, and compacts after restore', async () => {
	const full = Array.from({ length: 16 }, (_, i) => `ABC-${10 + i}:${dismissed}`).join(',');
	expect(full).toHaveLength(255);
	remote = full;
	await loadTriage();
	refused = 403;
	await expect(setInboxTriage('ABC-26', { dismissedAt })).rejects.toThrow();
	expect(remote).toBe(full);
	expect(Object.keys(inboxTriage.get())).toHaveLength(16);
	refused = 0;
	await setInboxTriage('ABC-26', { dismissedAt });
	expect(remote).toMatch(/^parts:/);
	await loadTriage();
	expect(Object.keys(inboxTriage.get())).toHaveLength(17);
	const previous = remote;
	await expect(setInboxTriage('A'.repeat(4000) + '-1', { dismissedAt })).rejects.toThrow('4000');
	expect(remote).toBe(previous);
	await setInboxTriage('ABC-10', null);
	expect(remote).toHaveLength(255);
	expect(triageError.get()).toBe('');
});

test('bad data, including corruption between opening Inbox and saving, is never overwritten', async () => {
	for (const text of ['', 'A-1', 'A-1:', '../A-1:abc', 'A-1:zzzzzzzzzzzzzz', 'A-1:1,A-1:2', 'X'.repeat(256)]) {
		remote = text;
		await loadTriage();
		expect(canTriage.get()).toBe(false);
		expect(triageError.get()).toContain('Invalid');
	}
	remote = null;
	await loadTriage();
	await expect(setInboxTriage('A-1,B-2', { dismissedAt })).rejects.toThrow('Invalid');
	await expect(setInboxTriage('A-1', { dismissedAt: 'bad' })).rejects.toThrow('Invalid');
	remote = 'damaged';
	await expect(setInboxTriage('A-1', { dismissedAt })).rejects.toThrow('Invalid');
	expect(calls.some((r) => r.method === 'PUT')).toBe(false);
});

test('a slow refresh cannot undo a save, and a refused write cannot change the confirmed state', async () => {
	await loadTriage();
	const pending = Promise.withResolvers<Response>();
	const normal = fetch;
	globalThis.fetch = (() => pending.promise) as typeof fetch;
	const refresh = loadTriage();
	globalThis.fetch = normal;
	await setInboxTriage('A-1', { dismissedAt });
	pending.resolve(new Response('-'));
	await refresh;
	expect(inboxTriage.get()).toEqual({ 'A-1': { dismissedAt } });
	const locks = updateLocks.get();
	refused = 403;
	await expect(setInboxTriage('A-1', null)).rejects.toThrow('403');
	expect(triageError.get()).toContain('403');
	expect(inboxTriage.get()).toEqual({ 'A-1': { dismissedAt } });
	expect(updateLocks.get()).toBe(locks);
});

test('Server never requests Cloud preferences and a login change cancels a pending update', async () => {
	me.set({ ...account, kind: 'server' });
	await loadTriage();
	await expect(setInboxTriage('A-1', { dismissedAt })).rejects.toThrow('unavailable');
	expect(calls).toHaveLength(0);
	me.set(account);
	await loadTriage();
	const normal = fetch;
	globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
		const response = await normal(...args);
		me.set({ ...account, sessionId: 'other' });
		return response;
	}) as typeof fetch;
	await expect(setInboxTriage('A-1', { dismissedAt })).rejects.toThrow('account changed');
	expect(calls.some((r) => r.method === 'PUT')).toBe(false);
	expect(canTriage.get()).toBe(false);
	expect(triageError.get()).toBe('');
});
