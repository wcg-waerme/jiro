import { expect, test } from 'bun:test';
import { issues, open } from '#lib/modules/issue/model/issue.model.ts';
import { flush, notice, queue, send } from '#lib/modules/issue/model/queue.model.ts';
import { error, me, offline } from '#lib/modules/session/model/session.model.ts';
import type { Issue } from '#lib/shared/jira/api.ts';

const key = 'RETRY-1';
const path = 'api/3/issue/' + key + '/comment';
const author = { accountId: 'original' };
const user = { sessionId: 'original-session', site: 'https://test.invalid', kind: 'cloud' as const, user: { id: author.accountId, name: 'Original' } };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

test('a lost confirmation survives a refused lookup, a reload and an account change without another POST', async () => {
	const saved = { fetch, me: me.get(), queue: queue.get(), issues: issues.get(), notice: notice.get(), error: error.get(), offline: offline.get() };
	me.set(user);
	queue.set([]);
	issues.set({ [key]: { key, comments: [{ id: 'existing' }] } as Issue });
	const sent: string[] = [];
	const edits: string[] = [];
	const checked: string[] = [];
	let check: 'refused' | 'incomplete' | 'confirmed' | 'expired' = 'refused';
	globalThis.fetch = (async (url: string, init?: RequestInit) => {
		if (url.endsWith('issue/RETRY-1?fields=project')) return json({ key, fields: { project: { key: 'RETRY', projectTypeKey: 'software' } } });
		if (init?.method === 'PUT') {
			edits.push(url.split('/').at(-1)!);
			return json({});
		}
		if (init?.method === 'POST' && url.endsWith(path)) {
			sent.push(JSON.parse(String(init.body)).properties[0].value.id);
			throw new TypeError('Connection reset after Jira accepted the comment');
		}
		if (url.includes(path + '?')) {
			if (check === 'expired') return json({}, 401);
			if (check === 'incomplete') return json({ startAt: 0, total: 3, comments: [] });
			// A busy issue where the new comment has slipped to the second page.
			if (url.endsWith('startAt=0')) return json({ startAt: 0, total: 3, comments: [{ id: 'newer', author: { accountId: 'someone else' } }] });
			return json({ startAt: 1, total: 3, comments: [{ id: 'existing', author }, { id: 'posted', author }] });
		}
		if (url.endsWith('/properties/jiro.submission')) {
			checked.push(url.split('/').at(-3)!);
			return check === 'refused' ? json({}, 403) : json({ value: { id: sent[0] } });
		}
		return json({}, 404); // the subsequent issue refresh
	}) as typeof fetch;
	try {
		expect(await send(key, 'POST', path, { body: 'Hello' }, 'Commenting')).toBe(false);
		await flush();
		expect(sent).toHaveLength(1);
		expect(checked).toEqual(['posted']);
		expect(queue.get()).toHaveLength(1);
		expect(notice.get()).toContain('still queued');

		const edit = (key: string) => ({ key, savedAt: Date.now(), method: 'PUT', path: 'api/3/issue/' + key, body: {}, label: 'Editing' });
		const waiting = [...queue.get(), edit(key)];
		queue.set([...waiting, edit('OTHER-1')]);
		await flush();
		await open('OTHER-1');
		expect(edits).toEqual(['OTHER-1']);
		expect(queue.get()).toEqual(waiting);

		check = 'incomplete';
		await flush();
		expect(sent).toHaveLength(1);
		expect(queue.get()).toEqual(waiting);

		check = 'expired';
		await flush();
		expect(me.get()).toBeNull();
		expect(queue.get()).toEqual(waiting);
		expect(edits).toEqual(['OTHER-1']);

		// After a reload the issue cache can already contain the new comment.
		queue.set(JSON.parse(JSON.stringify(queue.get())));
		issues.set({ [key]: { key, comments: [{ id: 'posted' }] } as Issue });
		me.set({ ...user, user: { id: 'different', name: 'Elsewhere' } });
		check = 'confirmed';
		await flush();
		expect(checked).toEqual(['posted', 'posted']);
		expect(queue.get()).toHaveLength(2);

		me.set(user);
		await flush();
		await open(key);
		expect(checked).toEqual(['posted', 'posted', 'posted']);
		expect(edits).toEqual(['OTHER-1', key]);
		expect(sent).toHaveLength(1);
		expect(queue.get()).toEqual([]);
	} finally {
		globalThis.fetch = saved.fetch;
		me.set(saved.me);
		queue.set(saved.queue);
		issues.set(saved.issues);
		notice.set(saved.notice);
		error.set(saved.error);
		offline.set(saved.offline);
	}
});

test('the first POST is already queued while in flight and its response still reaches the caller', async () => {
	const saved = { fetch, me: me.get(), queue: queue.get() };
	me.set(user);
	queue.set([]);
	let calls = 0;
	const started = Promise.withResolvers<void>();
	const response = Promise.withResolvers<Response>();
	globalThis.fetch = (async (url: string) => {
		if (url.endsWith('issue/RETRY-1?fields=project')) return json({ key, fields: { project: { key: 'RETRY', projectTypeKey: 'software' } } });
		calls++;
		started.resolve();
		return response.promise;
	}) as typeof fetch;
	try {
		const direct = send(key, 'POST', path, { body: 'Hello' }, 'Commenting');
		await started.promise;
		const pending = JSON.parse(JSON.stringify(queue.get()));
		const replay = flush();
		me.set({ ...user, user: { ...user.user, name: 'Updated' } });
		response.resolve(json({}, 201));
		expect(await direct).toBe(true);
		await replay;
		expect(pending[0].submission.attempted).toBe(true);
		expect(pending[0].body.body).toBe('Hello');
		expect(pending[0].body.properties[0].value.id).toBe(pending[0].submission.id);
		expect(queue.get()).toEqual([]);
		expect(calls).toBe(1);

		globalThis.fetch = (async () => json({ error: 'Forbidden' }, 403)) as typeof fetch;
		await expect(send(key, 'POST', path, { body: 'Hello' }, 'Commenting')).rejects.toThrow('Forbidden');
		expect(queue.get()).toEqual([]);

		globalThis.fetch = (async () => json({ error: 'Sign in again' }, 401)) as typeof fetch;
		expect(await send(key, 'POST', path, { body: 'Keep for the same account' }, 'Commenting')).toBe(false);
		expect(me.get()).toBeNull();
		expect(queue.get()).toHaveLength(1);
		queue.set([]);
		me.set(user);

		// A stale 401 must never clear the replacement session or replay into it.
		const next = { ...user, sessionId: 'replacement' };
		globalThis.fetch = (async () => {
			calls++;
			me.set(next);
			return json({ error: 'Expired' }, 401);
		}) as typeof fetch;
		await expect(send(key, 'POST', path, { body: 'Hello' }, 'Commenting')).rejects.toThrow('Expired');
		expect(me.get()).toEqual(next);
		expect(calls).toBe(2);
	} finally {
		globalThis.fetch = saved.fetch;
		me.set(saved.me);
		queue.set(saved.queue);
	}
});
