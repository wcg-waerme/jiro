import { expect, test } from 'bun:test';
import { normalize } from '#lib/shared/jira/api.ts';
import { me, offline } from '#lib/modules/session/model/session.model.ts';
import { issues, suspendCommentAccess } from '#lib/modules/issue/model/issue.model.ts';
import { fillInbox, inbox } from '#lib/modules/views/model/inbox.model.ts';
import { lists } from '#lib/modules/views/model/navigation.model.ts';

test('a mixed Inbox finishes every partial page once and rechecks just the private reply on return', async () => {
	const old = { fetch, me: me.get(), offline: offline.get(), issues: issues.get(), lists: lists.get() };
	const account = { site: 'https://sandbox.invalid', kind: 'cloud' as const, oauth: true, sessionId: 'mixed', user: { id: 'me', name: 'Me' } };
	const created = new Date().toISOString();
	const first = { id: '1', created, author: { accountId: 'someone', displayName: 'Someone' }, body: 'Hello', jsdPublic: true };
	const keys = Array.from({ length: 120 }, (_, i) => (i < 80 ? 'DEV-' : 'HELP-') + (i + 1));
	const fields = (key: string) => ({
		summary: 'Example', updated: created, status: { id: '1', name: 'Open' },
		project: { key: key.split('-')[0], projectTypeKey: key.startsWith('DEV-') ? 'software' : 'service_desk' }
	});
	const calls: string[] = [];
	try {
		me.set(account);
		offline.set(false);
		issues.set(Object.fromEntries(keys.map(key => [key, normalize({ key, fields: fields(key) })])));
		lists.set({ inbox: { keys, at: Date.now() } });
		globalThis.fetch = (async (input: string) => {
			const path = new URL(input, account.site).pathname.split('/issue/')[1];
			calls.push(path);
			if (path.endsWith('/comment')) {
				const internal = path === 'HELP-120/comment';
				const second = { ...first, id: '2', jsdPublic: !internal, body: '[~accountid:me] Later' };
				return Response.json({ comments: [first, second], startAt: 0, total: 2 });
			}
			return Response.json({ key: path, fields: { ...fields(path), comment: { comments: [first], total: 2 } }, changelog: { histories: [] } });
		}) as typeof fetch;
		for (let n = 1; n <= 6; n++) {
			await fillInbox();
			expect(calls).toHaveLength(n * 40);
		}
		await fillInbox();
		expect(calls).toHaveLength(240);
		expect(new Set(calls).size).toBe(240);
		const mentions = () => inbox.get().filter(e => e.kind === 'mention');
		expect(mentions()).toHaveLength(120);
		suspendCommentAccess();
		expect(mentions()).toHaveLength(119);
		await fillInbox();
		expect(calls.slice(240)).toEqual(['HELP-120', 'HELP-120/comment']);
		expect(mentions()).toHaveLength(120);
	} finally {
		globalThis.fetch = old.fetch;
		me.set(old.me);
		offline.set(old.offline);
		issues.set(old.issues);
		lists.set(old.lists);
	}
});
