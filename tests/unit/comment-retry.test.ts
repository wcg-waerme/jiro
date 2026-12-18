import { expect, test } from 'bun:test';
import { issues, open } from '#lib/modules/issue/model/issue.model.ts';
import { flush, notice, queue, send } from '#lib/modules/issue/model/queue.model.ts';
import { error, me, offline } from '#lib/modules/session/model/session.model.ts';
import type { Issue } from '#lib/shared/jira/api.ts';

const key = 'RETRY-1';
const path = 'api/3/issue/' + key + '/comment';
const author = { accountId: 'original' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

test('a lost confirmation survives a refused lookup, a reload and an account change without another POST', async () => {
	const saved = { fetch, me: me.get(), queue: queue.get(), issues: issues.get(), notice: notice.get(), error: error.get(), offline: offline.get() };
	const user = { site: 'https://test.invalid', kind: 'cloud' as const, user: { id: author.accountId, name: 'Original' } };
	me.set(user);
	queue.set([]);
	issues.set({ [key]: { key, comments: [{ id: 'existing' }] } as Issue });
	const sent: string[] = [];
	const checked: string[] = [];
	let check: 'refused' | 'incomplete' | 'confirmed' = 'refused';
	globalThis.fetch = (async (url: string, init?: RequestInit) => {
		if (init?.method === 'POST' && url.endsWith(path)) {
			sent.push(JSON.parse(String(init.body)).properties[0].value.id);
			throw new TypeError('Connection reset after Jira accepted the comment');
		}
		if (url.includes(path + '?')) {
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
		await send(key, 'POST', path, { body: 'Hello' }, 'Commenting');
		await flush();
		expect(sent).toHaveLength(1);
		expect(checked).toEqual(['posted']);
		expect(queue.get()).toHaveLength(1);
		expect(notice.get()).toContain('still queued');

		check = 'incomplete';
		await flush();
		expect(sent).toHaveLength(1);
		expect(queue.get()).toHaveLength(1);

		// After a reload the issue cache can already contain the new comment.
		queue.set(JSON.parse(JSON.stringify(queue.get())));
		issues.set({ [key]: { key, comments: [{ id: 'posted' }] } as Issue });
		me.set({ ...user, user: { id: 'different', name: 'Elsewhere' } });
		check = 'confirmed';
		await flush();
		expect(checked).toEqual(['posted']);
		expect(queue.get()).toHaveLength(1);

		me.set(user);
		await flush();
		await open(key);
		expect(checked).toEqual(['posted', 'posted']);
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
