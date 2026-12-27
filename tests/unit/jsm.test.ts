import { afterEach, beforeEach, expect, test } from 'bun:test';
import { error, me, offline } from '#lib/modules/session/model/session.model.ts';
import { updateLocks } from '#lib/shared/helpers/update-lock.ts';
import { requestFiles, setRequestFiles, sendCustomerDocument, projectKind, requestAccess, postRequestComment, requestAudiences, ordinaryCommentTarget } from '#lib/modules/issue/model/service-request.ts';
import { draftsFor, forgetDrafts } from '#lib/modules/issue/model/drafts.model.ts';
import { attach } from '#lib/modules/issue/model/edit.model.ts';
import { issues, open } from '#lib/modules/issue/model/issue.model.ts';
import { flush, notice, queue, send } from '#lib/modules/issue/model/queue.model.ts';

const account = { site: 'https://service.invalid', kind: 'cloud' as const, sessionId: 'original', user: { id: 'agent', name: 'Example' } };
const ticket = { key: 'DESK-4', project: { key: 'DESK', name: 'Support', type: 'service_desk' } };
const request = 'servicedeskapi/request/DESK-4';
const permissions = { ADD_COMMENTS: { havePermission: true }, SERVICEDESK_AGENT: { havePermission: true } };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const authorized = (url: string) => {
	if (url.endsWith(request)) return json({ issueKey: ticket.key, serviceDeskId: '9' });
	if (url.endsWith('api/2/mypermissions?issueKey=DESK-4&permissions=ADD_COMMENTS,SERVICEDESK_AGENT')) return json({ permissions });
	throw new Error('Unexpected request');
};

let saved: { fetch: typeof fetch; me: ReturnType<typeof me.get>; queue: ReturnType<typeof queue.get> };
beforeEach(() => {
	saved = { fetch, me: me.get(), queue: queue.get() };
	me.set(account);
	queue.set([]);
});
afterEach(() => {
	globalThis.fetch = saved.fetch;
	me.set(saved.me);
	queue.set(saved.queue);
});

test('project metadata decides the composer, a failed lookup never enables a generic comment', async () => {
	const partial = { ...ticket, project: { key: 'DESK', name: 'A new name' } };
	const software = { ...ticket, project: { ...ticket.project, type: 'software' } };
	let read = 0;
	globalThis.fetch = (async (url: string) => {
		read++;
		if (url.endsWith('/project/DESK')) return json({ key: 'DESK', projectTypeKey: 'service_desk' });
		return authorized(url);
	}) as typeof fetch;
	expect(projectKind(software)).toBe('ordinary');
	expect(projectKind(ticket)).toBe('service');
	expect(projectKind(partial)).toBe('unknown');
	expect(await requestAccess(software, account)).toBe('ordinary');
	expect(read).toBe(0);
	expect(await requestAccess(partial, account)).toBe('agent');
	expect(read).toBe(3);
	globalThis.fetch = (async () => json({}, 404)) as typeof fetch;
	expect(await requestAccess(partial, account)).toBe('denied');
	expect(await requestAccess(ticket, account)).toBe('denied');
});

test('JSM notes and replies use explicit, distinct audiences on the request endpoint', async () => {
	const writes: unknown[] = [];
	globalThis.fetch = (async (url: string, init?: RequestInit) => {
		if (init?.method !== 'POST') return authorized(url);
		const payload = JSON.parse(String(init.body));
		writes.push({ path: url.slice(url.indexOf('servicedeskapi')), payload });
		return json({ id: String(writes.length), public: payload.public }, 201);
	}) as typeof fetch;
	await postRequestComment(ticket, account, 'internal', 'Check the logs');
	await postRequestComment(ticket, account, 'public', 'Thanks for your report.');
	expect(writes).toEqual([
		{ path: request + '/comment', payload: { public: false, body: 'Check the logs' } },
		{ path: request + '/comment', payload: { public: true, body: 'Thanks for your report.' } }
	]);
	await expect(send(ticket.key, 'POST', request + '/comment', { body: 'Unsafe' }, 'Commenting')).rejects.toThrow();
	expect(queue.get()).toEqual([]);
});

test('no delivery on incomplete permissions, a mismatched request or a stale login', async () => {
	let writes = 0;
	let response = { issueKey: ticket.key, serviceDeskId: '1' };
	let rights: unknown = {};
	globalThis.fetch = (async (url: string, init?: RequestInit) => {
		if (init?.method === 'POST') writes++;
		return json(url.endsWith(request) ? response : { permissions: rights });
	}) as typeof fetch;
	for (rights of [{}, { ...permissions, SERVICEDESK_AGENT: { havePermission: false } }, { ...permissions, ADD_COMMENTS: { havePermission: 'true' } }]) {
		await expect(postRequestComment(ticket, account, 'internal', 'private')).rejects.toThrow('Nothing was sent');
	}
	rights = permissions;
	response = { ...response, issueKey: 'DESK-5' };
	await expect(postRequestComment(ticket, account, 'public', 'Hello')).rejects.toThrow('Nothing was sent');
	globalThis.fetch = (async (url: string, init?: RequestInit) => {
		if (init?.method === 'POST') writes++;
		me.set({ ...account, sessionId: 'replacement' });
		return authorized(url);
	}) as typeof fetch;
	await expect(postRequestComment(ticket, account, 'internal', 'private')).rejects.toThrow('Nothing was sent');
	expect(writes).toBe(0);
});

test('a refused or unconfirmed reply is never replayed through the queue', async () => {
	let attempts = 0;
	for (const reply of [() => json({}, 403), () => json({ id: '13', public: false }, 201), () => { throw new TypeError('disconnected'); }]) {
		globalThis.fetch = (async (url: string, init?: RequestInit) => {
			if (init?.method !== 'POST') return authorized(url);
			attempts++;
			return reply();
		}) as typeof fetch;
		await expect(postRequestComment(ticket, account, 'public', 'Hello')).rejects.toThrow();
	}
	expect(attempts).toBe(3);
	expect(queue.get()).toEqual([]);
});

test('comment visibility follows JSM across pages without guessing missing values', async () => {
	globalThis.fetch = (async (url: string) => url.includes('?start=0')
		? json({ start: 0, isLastPage: false, values: [{ id: '1', public: true }, { id: '2' }] })
		: json({ start: 2, isLastPage: true, values: [{ id: '3', public: false }, { id: '4', public: 'false' }] })) as typeof fetch;
	expect(await requestAudiences(ticket.key, account, ['1', '2', '3', '4'])).toEqual({ '1': 'public', '3': 'internal' });
});

test('an old queue cannot send a generic comment to a moved or service ticket', async () => {
	for (const [key, projectTypeKey, accepted] of [
		['DESK-4', 'service_desk', false], ['DESK-5', 'software', false], ['DESK-4', 'software', true]
	] as const) {
		globalThis.fetch = (async () => json({ key, fields: { project: { key: 'DESK', projectTypeKey } } })) as typeof fetch;
		expect(await ordinaryCommentTarget(ticket.key)).toBe(accepted);
	}
});

test('refuse unexpected visibility and surface a Jira response exposing an internal note', async () => {
	globalThis.fetch = (async (url: string, init?: RequestInit) =>
		init?.method === 'POST' ? json({ id: '42', public: true }, 201) : authorized(url)) as typeof fetch;
	await expect(postRequestComment(ticket, account, 'internal', 'note')).rejects.toThrow('visible to customers');
});

test('a queued comment on an issue now in a service project is restored for review, never sent', async () => {
	const saved = { issues: issues.get(), notice: notice.get(), error: error.get(), offline: offline.get() };
	const key = ticket.key;
	queue.set([{ key, savedAt: Date.now(), method: 'POST', path: `api/3/issue/${key}/comment`, body: { body: 'Review my audience' }, label: 'Commenting' }]);
	let writes = 0;
	globalThis.fetch = (async (url: string, init?: RequestInit) => {
		if (init?.method !== 'GET') writes++;
		if (url.endsWith('issue/DESK-4?fields=project')) return json({ key, fields: { project: { key: 'DESK', projectTypeKey: 'service_desk' } } });
		return json({}, 404);
	}) as typeof fetch;
	try {
		await flush();
		await open(key);
		expect(writes).toBe(0);
		expect(queue.get()).toEqual([]);
		expect(notice.get()).toContain('Check the audience');
		expect(draftsFor(account.site, account.user.id)?.get()[key]).toBe('Review my audience');
	} finally {
		issues.set(saved.issues);
		notice.set(saved.notice);
		error.set(saved.error);
		offline.set(saved.offline);
		forgetDrafts(account.site, account.user.id);
	}
});

test('ordinary files, comments and edits check the live target before the first write, even with an ordinary cached project', async () => {
	const saved = issues.get();
	const key = ticket.key;
	let writes = 0;
	issues.set({ [key]: { ...ticket, project: { ...ticket.project, type: 'software' } } as any });
	try {
		for (const [live, type] of [[key, 'service_desk'], ['OTHER-1', 'software']]) {
			globalThis.fetch = (async (_url: string, init?: RequestInit) => {
				if (init?.method !== 'GET') writes++;
				return json({ key: live, fields: { project: { key: 'DESK', projectTypeKey: type } } });
			}) as typeof fetch;
			await expect(attach(key, [new File(['Private'], 'private.txt')])).rejects.toThrow('Check the audience');
			for (const version of ['2', '3']) {
				const path = 'api/' + version + '/issue/' + key + '/comment';
				await expect(send(key, 'POST', path, { body: 'Private' }, 'Commenting')).rejects.toThrow('Check the audience');
				await expect(send(key, 'PUT', path + '/42', { body: 'Edited' }, 'Editing')).rejects.toThrow('Check the audience');
			}
			expect(queue.get()).toEqual([]);
		}
		expect(writes).toBe(0);
	} finally {
		issues.set(saved);
	}
});

const agentRights = { ...permissions, CREATE_ATTACHMENTS: { havePermission: true }, EDIT_OWN_COMMENTS: { havePermission: true } };
const document = { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Example' }] }] };

test('partial uploads, an access change and a desk change never publish any files', async () => {
	const files = ['first', 'second'].map((name) => new File([name], name + '.txt'));
	for (const scenario of ['no permission', 'partial', 'duplicate', 'desk', 'session', 'revoked']) {
		let uploads = 0, deliveries = 0;
		me.set(account);
		globalThis.fetch = (async (url: string, init?: RequestInit) => {
			if (url.includes('/mypermissions?')) return json({
				permissions: scenario === 'no permission' || (scenario === 'revoked' && uploads) ? permissions : agentRights
			});
			if (url.endsWith(request)) return json({ issueKey: ticket.key, serviceDeskId: scenario === 'desk' && uploads ? '2' : '9' });
			if (url.endsWith('servicedeskapi/servicedesk/9/attachTemporaryFile') && init?.body instanceof FormData) {
				uploads++;
				if (scenario === 'session') me.set({ ...account, sessionId: 'other' });
				if (scenario === 'partial' && uploads === 2) return json({ temporaryAttachments: [] });
				return json({ temporaryAttachments: [{ temporaryAttachmentId: scenario === 'duplicate' ? '1' : String(uploads) }] });
			}
			deliveries++;
			return json({}, 403);
		}) as typeof fetch;
		await expect(postRequestComment(ticket, account, 'internal', 'Do not publish', files)).rejects.toThrow();
		expect(uploads).toBe(scenario === 'no permission' ? 0 : scenario === 'session' ? 1 : 2);
		expect(deliveries).toBe(0);
		expect(updateLocks.get()).toBe(0);
		expect(queue.get()).toEqual([]);
	}
});

test('missing or contradictory attachment confirmation leaves an actionable error and never retries', async () => {
	let deliveries = 0;
	let response: unknown;
	globalThis.fetch = (async (url: string) => {
		if (url.includes('/mypermissions?')) return json({ permissions: agentRights });
		if (url.endsWith('/attachTemporaryFile')) return json({ temporaryAttachments: [{ temporaryAttachmentId: '1' }] });
		if (!url.endsWith(request + '/attachment')) return authorized(url);
		deliveries++;
		return json(response, 201);
	}) as typeof fetch;
	const sendFiles = () => postRequestComment(ticket, account, 'internal', '', [new File(['test'], 'test.txt')]);
	response = { comment: { id: '1', public: true }, attachments: { values: [{}] } };
	await expect(sendFiles()).rejects.toThrow('visible to customers');
	response = { comment: { id: '2', public: false }, attachments: { values: [] } };
	await expect(sendFiles()).rejects.toThrow('Check the attachments');
	response = { attachments: { values: [{}] } };
	await expect(sendFiles()).rejects.toThrow('Check the request');
	expect(deliveries).toBe(3);
	expect(queue.get()).toEqual([]);
});

test('only an unchanged public reply by this agent can be edited, never a private or stale copy', async () => {
	const edit = { id: '10', original: document };
	let writes = 0;
	for (const scenario of ['denied', 'unknown', 'internal', 'wrong author', 'changed', 'other comment']) {
		globalThis.fetch = (async (url: string, init?: RequestInit) => {
			if (init?.method !== 'GET') writes++;
			if (url.includes('/mypermissions?')) return json({ permissions: scenario === 'denied' ? permissions : agentRights });
			if (!url.endsWith('/comment/10')) return authorized(url);
			const author = { accountId: scenario === 'wrong author' ? 'someone' : 'agent' };
			return json({
				id: scenario === 'other comment' ? '11' : '10', author,
				public: scenario === 'unknown' ? undefined : scenario !== 'internal',
				body: scenario === 'changed' ? { ...document, content: [] } : document
			});
		}) as typeof fetch;
		await expect(sendCustomerDocument(ticket, account, document, edit)).rejects.toThrow();
	}
	expect(writes).toBe(0);
	expect(updateLocks.get()).toBe(0);
});

test('a successful platform write still needs customer visibility confirmation from JSM', async () => {
	let writes = 0;
	globalThis.fetch = (async (url: string, init?: RequestInit) => {
		if (init?.method === 'POST') {
			writes++;
			return json({ id: '82', jsdPublic: true }, 201);
		}
		if (url.endsWith(request + '/comment/82')) return json({ id: '82', public: false });
		return authorized(url);
	}) as typeof fetch;
	await expect(sendCustomerDocument(ticket, account, document)).rejects.toThrow('internal');
	expect(writes).toBe(1);
	expect(queue.get()).toEqual([]);
	expect(updateLocks.get()).toBe(0);
});

test('unsent files stay in the current login and cannot be restored by a stale composer', () => {
	const files = [new File(['Private'], 'trace.txt')];
	setRequestFiles(account, ticket.key, 'internal', files);
	me.set({ ...account });
	expect(requestFiles.get()[ticket.key]).toEqual({ internal: files, public: [] });
	me.set({ ...account, sessionId: 'other' });
	expect(requestFiles.get()).toEqual({});
	setRequestFiles(account, ticket.key, 'public', files);
	expect(requestFiles.get()).toEqual({});
});
