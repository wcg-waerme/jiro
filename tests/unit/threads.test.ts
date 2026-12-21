import { afterEach, beforeEach, expect, test } from 'bun:test';
import { cloudComments, commentFeed } from '#lib/modules/issue/model/comments.ts';
import { draftsFor, forgetDrafts, restoreDraft } from '#lib/modules/issue/model/drafts.model.ts';
import { comment } from '#lib/modules/issue/model/edit.model.ts';
import { issues, open } from '#lib/modules/issue/model/issue.model.ts';
import { flush, notice, queue } from '#lib/modules/issue/model/queue.model.ts';
import { error, me, offline } from '#lib/modules/session/model/session.model.ts';
import { normalize, normalizeComment } from '#lib/shared/jira/api.ts';
import { toAdf, toPm } from '#lib/shared/jira/adf.ts';

const key = 'APP-7';
const session = { site: 'https://threads.invalid', kind: 'cloud' as const, user: { id: 'me', name: 'Member' } };
const body = { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Keep my answer' }] }] };
const row = (id: number, time: string, parentId?: number) => ({ id, parentId, body, created: '2026-01-02T' + time });
const initial = row(10, '12:00:00+0200');
const source = { key, fields: {
	project: { key: 'APP', projectTypeKey: 'software' }, status: { id: '1', name: 'Open' },
	comment: { comments: [initial] }, description: null, updated: initial.created
} };
const saved = () => ({ fetch, me: me.get(), issues: issues.get(), notice: notice.get(), queue: queue.get(), error: error.get(), offline: offline.get() });
let previous: ReturnType<typeof saved>;
beforeEach(() => {
	previous = saved();
	me.set(session);
	notice.set('');
	queue.set([]);
	issues.set({ [key]: normalize(source) });
});
afterEach(() => {
	globalThis.fetch = previous.fetch;
	me.set(previous.me);
	issues.set(previous.issues);
	notice.set(previous.notice);
	queue.set(previous.queue);
	error.set(previous.error);
	offline.set(previous.offline);
	forgetDrafts(session.site, 'me');
});

test('comments sort by time zone, keep answers oldest first, and preserve orphaned or cyclic references', () => {
	const rows = [row(15, '13:00:00Z', 14), row(12, '11:00:00Z'), row(14, '12:00:00Z', 10), initial,
		row(9, '09:00:00Z', 8), row(6, '06:00:00Z', 7), row(7, '07:00:00Z', 6)].map(normalizeComment);
	const feed = commentFeed(rows, true);
	expect(feed.map((e) => e.comment?.id)).toEqual(['12', '10', '14', '15', '9', '7', '6']);
	expect(feed[3].root?.id).toBe('10');
	expect(feed.slice(4).every((e) => !e.root)).toBe(true);
	expect(commentFeed(rows, false).map((e) => e.comment?.id)).toEqual(['6', '7', '9', '10', '14', '15', '12']);
	expect(commentFeed(rows, true, []).map((e) => e.comment?.id)).toEqual(['15', '14', '12', '10', '9', '7', '6']);
});

test('comment pages preserve embedded rich text and restrictions and reject repeated or incomplete results', async () => {
	const embedded = normalizeComment({ ...initial, visibility: { type: 'role' }, jsdPublic: false });
	let last: unknown[] = [row(11, '11:01:00Z', 10)];
	globalThis.fetch = (async (url: string) => {
		const startAt = url.endsWith('startAt=0') ? 0 : 1;
		return Response.json({ startAt, total: 2, comments: startAt ? last : [{ id: '10' }] });
	}) as typeof fetch;
	const read = () => cloudComments('api/3/issue/APP-7/comment', () => true, [embedded]);
	expect(await read()).toMatchObject([{ ...embedded }, { id: '11', parentId: '10' }]);
	last = [];
	await expect(read()).rejects.toThrow('Incomplete comment page');
	last = [initial];
	await expect(read()).rejects.toThrow('Invalid comment ID');
});

test('a late refusal cannot merge replies to different threads or copy a reply into a new comment', () => {
	const drafts = draftsFor(session.site, 'me')!;
	const lost = { ...toPm(body), replyTo: '10' };
	const next = { ...toPm(body), replyTo: '12' };
	drafts.setKey(key, next);
	restoreDraft(session.site, 'me', key, lost);
	restoreDraft(session.site, 'me', key, toPm(body));
	const stored = draftsFor(session.site, 'me')!.get();
	expect(stored[key]).toEqual(next);
	expect(Object.values(stored)).toEqual(expect.arrayContaining([next, lost, toPm(body)]));
	expect(toAdf(lost)).toEqual(body);
});

test('read back the returned ID using full comments even if the POST response and embedded issue omit parentId', async () => {
	const calls: string[] = [];
	globalThis.fetch = (async (url: string, init?: RequestInit) => {
		if (url.endsWith('?fields=project')) return Response.json(source);
		if (url.endsWith('/comment/10')) return Response.json(initial);
		if (init?.method === 'POST' && url.endsWith('/comment')) {
			calls.push('posted');
			expect(JSON.parse(String(init.body))).toMatchObject({ body, parentId: '10', properties: [{ key: 'jiro.submission' }] });
			return Response.json({ id: 11 }, { status: 201 });
		}
		if (url.includes('/comment?')) {
			calls.push('read');
			return Response.json({ comments: [initial, row(11, '11:01:00Z', 10)], total: 2 });
		}
		return Response.json(source);
	}) as typeof fetch;
	await comment(key, body, undefined, '10');
	expect(calls).toEqual(['posted', 'read']);
	expect(issues.get()[key].comments?.at(-1)).toMatchObject({ id: '11', parentId: '10', body });
	expect(queue.get()).toEqual([]);
	expect(notice.get()).toBe('');
});

test('a queued Cloud reply cannot follow an issue to a service project or post under changed visibility', async () => {
	for (const change of ['service', 'restricted', 'internal']) {
		let connected = false;
		let moved = false;
		const writes: string[] = [];
		globalThis.fetch = (async (url: string, init?: RequestInit) => {
			if (!connected) throw new TypeError('offline');
			if (init?.method === 'POST') writes.push(url);
			if (moved && url.endsWith('?fields=project'))
				return Response.json({ key, fields: { project: { key: 'APP', projectTypeKey: 'service_desk' } } });
			if (change === 'service' && url.endsWith('/comment/10')) {
				moved = true;
				return Response.json(initial);
			}
			if (url.endsWith('/comment/10')) return Response.json({ ...initial,
				...(change === 'internal' ? { jsdPublic: false } : { visibility: { type: 'group', value: 'Agents' } }) });
			if (url.includes('/comment?')) return Response.json({ comments: [initial] });
			return Response.json(source);
		}) as typeof fetch;
		await comment(key, body, undefined, '10');
		await flush();
		expect(queue.get()[0]).toMatchObject({ body: { parentId: '10', body }, submission: { attempted: false } });
		expect(issues.get()[key].comments?.at(-1)).toMatchObject({ pending: true, parentId: '10' });
		queue.set(JSON.parse(JSON.stringify(queue.get())));
		connected = true;
		await flush();
		await open(key);
		expect(writes).toEqual([]);
		expect(queue.get()).toEqual([]);
		expect(draftsFor(session.site, 'me')!.get()[key]).toEqual({ ...toPm(body), replyTo: '10' });
		forgetDrafts(session.site, 'me');
	}
});

test('an attempted reply with no visible marker is kept for review, never blindly retried', async () => {
	let attempts = 0;
	globalThis.fetch = (async (url: string, init?: RequestInit) => {
		if (url.endsWith('/comment/10')) return Response.json(initial);
		if (init?.method === 'POST' && url.endsWith('/comment')) {
			attempts++;
			throw new TypeError('Response lost');
		}
		if (url.includes('/comment?')) return Response.json({ comments: [initial], total: 1 });
		return Response.json(source);
	}) as typeof fetch;
	await comment(key, body, undefined, '10');
	await flush();
	await open(key);
	expect(attempts).toBe(1);
	expect(queue.get()).toEqual([]);
	const [[slot, draft]] = Object.entries(draftsFor(session.site, 'me')!.get());
	expect(slot).toStartWith(key + ':review:');
	expect(draft).toEqual({ ...toPm(body), replyTo: '10' });
	expect(notice.get()).toContain('Check Jira');
});
