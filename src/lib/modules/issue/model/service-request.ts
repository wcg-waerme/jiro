import { freshWork } from './work-people.ts';
import { atom } from 'nanostores';
import { api, JiraError, type Issue, type Me } from '#lib/shared/jira/api.ts';
import type { Adf } from '#lib/shared/jira/adf.ts';
import { holdUpdate } from '#lib/shared/helpers/update-lock.ts';
import { me } from '#lib/modules/session/model/session.model.ts';

type Ticket = Pick<Issue, 'key' | 'project'>;
export type RequestAccess = 'ordinary' | 'agent' | 'denied' | 'unknown';
export type RequestAudience = 'internal' | 'public';

const request = (key: string) => `servicedeskapi/request/${encodeURIComponent(key)}`;

/** Never infer the project type from the project's name, issue type or the presence of comments. */
function kind(type?: string) {
	if (type === 'service_desk') return 'service';
	if (type === 'software' || type === 'business' || type === 'product_discovery') return 'ordinary';
	return 'unknown';
}

export const projectKind = (issue: Ticket) => kind(issue.project.type);

// A partial issue (e.g. from an older cache) may omit projectTypeKey. A failed
// lookup must never enable the ordinary Jira composer on a service project.
async function resolveKind(project: { key: string; type?: string }) {
	const known = kind(project.type);
	if (known !== 'unknown' || !project.key) return known;
	const data = await api('GET', `api/2/project/${encodeURIComponent(project.key)}`);
	return data?.key === project.key ? kind(data.projectTypeKey) : 'unknown';
}

// A profile refresh may replace Me without starting a new session.
export function sameSession(account: Me | null): account is Me {
	const now = me.get();
	return !!account && now?.site === account.site && now.user.id === account.user.id && now.sessionId === account.sessionId;
}

// Files belong to the current tab and login, across list previews and full views.
// Never serialize a File or restore it in a different account.
export const requestFiles = atom<Record<string, Record<RequestAudience, File[]>>>({});
me.listen((_, previous) => {
	if (!previous || !sameSession(previous)) requestFiles.set({});
});

export function setRequestFiles(owner: Me, key: string, audience: RequestAudience, files: File[]) {
	if (!sameSession(owner)) return;
	const next = { ...requestFiles.get() };
	const current = next[key] ?? { internal: [], public: [] };
	next[key] = { ...current, [audience]: files };
	if (!next[key].internal.length && !next[key].public.length) delete next[key];
	requestFiles.set(next);
}

/** An older queued Jira comment has no intended JSM audience. The issue may have moved in the meantime. */
export async function ordinaryCommentTarget(key: string) {
	const current = await api('GET', `api/2/issue/${encodeURIComponent(key)}?fields=project`);
	const project = current?.fields?.project;
	return current?.key === key && !!project?.key && (await resolveKind({ key: project.key, type: project.projectTypeKey })) === 'ordinary';
}

type Access = { access: RequestAccess; desk?: string; permissions?: Record<string, { havePermission?: boolean }> };

/** Check the actual request. A service project can contain ordinary issues too. */
async function verify(issue: Ticket, account: Me, extra = ''): Promise<Access> {
	const unknown: Access = { access: 'unknown' };
	if (!sameSession(account)) return unknown;
	const key = issue.key;
	try {
		const type = await resolveKind(issue.project);
		if (!sameSession(account) || issue.key !== key) return unknown;
		if (type !== 'service') return { access: type };
		const [ticket, rights] = await Promise.all([
			api('GET', request(key)),
			api('GET', 'api/2/mypermissions?issueKey=' + encodeURIComponent(key) + '&permissions=ADD_COMMENTS,SERVICEDESK_AGENT' + extra)
		]);
		if (!sameSession(account) || issue.key !== key || ticket?.issueKey !== key || !ticket.serviceDeskId) return unknown;
		const permissions = rights?.permissions;
		if (permissions?.ADD_COMMENTS?.havePermission !== true || permissions?.SERVICEDESK_AGENT?.havePermission !== true) return { access: 'denied' };
		return { access: 'agent', desk: String(ticket.serviceDeskId), permissions };
	} catch (e) {
		return { access: e instanceof JiraError && [403, 404].includes(e.status) ? 'denied' : 'unknown' };
	}
}

export async function requestAccess(issue: Ticket, account: Me): Promise<RequestAccess> {
	return (await verify(issue, account)).access;
}

/** For comments missing Jira's jsdPublic flag, ask JSM. Keep the issue's own ADF text and authors. */
export async function requestAudiences(key: string, account: Me, ids: string[]) {
	const missing = new Set(ids);
	const found: Record<string, RequestAudience> = {};
	let start = 0;
	while (missing.size && sameSession(account)) {
		const page = await api('GET', `${request(key)}/comment?start=${start}&limit=100`);
		if (!sameSession(account) || !Array.isArray(page?.values) || !page.values.length || page.start !== start) break;
		for (const c of page.values) {
			if (typeof c?.public === 'boolean' && missing.delete(String(c.id))) found[c.id] = c.public ? 'public' : 'internal';
		}
		if (page.isLastPage !== false) break;
		start += page.values.length;
	}
	return sameSession(account) ? found : {};
}

function assertCurrent(issue: Ticket, key: string, account: Me) {
	if (issue.key !== key || !sameSession(account)) throw new Error('Request or session changed. Check the request before trying again.');
}

const unconfirmed = (key: string) => new Error('Jira did not confirm delivery on ' + key + '. Check the request before sending again.');

// The final operation may succeed even when the response never reaches us.
// Never queue or retry a service message. Keep the draft until Jira confirms it.
async function deliver(key: string, path: string, payload: unknown, method: 'PUT' | 'POST' = 'POST') {
	try {
		return await api(method, path, payload);
	} catch (e) {
		if (e instanceof JiraError && e.status >= 400 && e.status < 500) throw e;
		throw unconfirmed(key);
	}
}

function confirmVisibility(key: string, comment: { id?: string; public?: boolean } | null, visible: boolean) {
	if (typeof comment?.public === 'boolean' && comment.public !== visible)
		throw new Error(comment.public
			? 'Jira reports your note on ' + key + ' is visible to customers. Check the request immediately.'
			: 'Jira reports your reply on ' + key + ' is internal. Check the request before sending again.');
	if (!comment?.id || comment.public !== visible) throw unconfirmed(key);
}

async function attachmentDesk(issue: Ticket, key: string, account: Me) {
	const { access, desk, permissions } = await verify(issue, account, ',CREATE_ATTACHMENTS');
	assertCurrent(issue, key, account);
	if (access !== 'agent' || !desk || !/^\d+$/.test(desk) || permissions?.CREATE_ATTACHMENTS?.havePermission !== true)
		throw new Error('Cannot verify permission to attach files. Nothing was sent.');
	return desk;
}

/** Stage files at the desk, not on the issue. Visibility is applied once to the whole message. */
async function prepareFiles(issue: Ticket, key: string, account: Me, files: File[]) {
	const desk = await attachmentDesk(issue, key, account);
	const ids = new Set<string>();
	for (const file of files) {
		assertCurrent(issue, key, account);
		const form = new FormData();
		form.append('file', file, file.name);
		const result = await api('POST', 'servicedeskapi/servicedesk/' + desk + '/attachTemporaryFile', form);
		const uploads = result?.temporaryAttachments;
		const id = uploads?.[0]?.temporaryAttachmentId;
		if (!Array.isArray(uploads) || uploads.length !== 1 || typeof id !== 'string' || !id.trim() || ids.has(id))
			throw new Error('Jira did not confirm the upload. No message was sent.');
		ids.add(id);
	}
	if (await attachmentDesk(issue, key, account) !== desk) throw new Error('The service desk changed. No message was sent.');
	return [...ids];
}

/** Both internal and public messages with files use JSM's audience-aware operation. */
export async function postRequestComment(issue: Ticket, account: Me, audience: RequestAudience, body: string, files: File[] = []) {
	if ((!body.trim() && !files.length) || (audience !== 'internal' && audience !== 'public')) throw new Error('Choose a recipient and enter a message.');
	const key = issue.key;
	const visible = audience === 'public';
	const release = holdUpdate();
	try {
		if (files.length) {
			const temporaryAttachmentIds = await prepareFiles(issue, key, account, files);
			assertCurrent(issue, key, account);
			const result = await deliver(key, request(key) + '/attachment', {
				temporaryAttachmentIds, public: visible, ...(body.trim() && { additionalComment: { body } })
			});
			confirmVisibility(key, result?.comment, visible);
			const attached = result?.attachments?.values;
			if (!Array.isArray(attached) || attached.length !== temporaryAttachmentIds.length)
				throw new Error('Message saved. Check the attachments in Jira before sending anything again.');
		} else {
			if (await requestAccess(issue, account) !== 'agent') throw new Error('Could not verify access to this request. Nothing was sent.');
			assertCurrent(issue, key, account);
			const result = await deliver(key, request(key) + '/comment', { body, public: visible });
			confirmVisibility(key, result, visible);
		}
	} finally {
		release();
	}
}

/** Jira Cloud takes ADF. Its jsdPublic flag is read-only. This path is exclusively for explicit customer replies. */
export async function sendCustomerDocument(issue: Ticket, account: Me, body: Adf, edit?: { id: string; original: Adf }) {
	const key = issue.key;
	if (account.kind !== 'cloud' || body?.type !== 'doc' || !body.content?.length) throw new Error('Enter a formatted reply in Jira Cloud.');
	const release = holdUpdate();
	try {
		body = await freshWork(body, account);
		const { access, permissions } = await verify(issue, account, edit ? ',EDIT_OWN_COMMENTS,EDIT_ALL_COMMENTS' : '');
		if (access !== 'agent') throw new Error('Could not verify access to this request. Nothing was sent.');
		assertCurrent(issue, key, account);
		const path = 'api/3/issue/' + encodeURIComponent(key) + '/comment';
		const getComment = (id: string) => api('GET', request(key) + '/comment/' + encodeURIComponent(id));
		let result;
		if (edit) {
			if (!edit.id || (permissions?.EDIT_OWN_COMMENTS?.havePermission !== true && permissions?.EDIT_ALL_COMMENTS?.havePermission !== true))
				throw new Error('Cannot verify permission to edit this reply.');
			const target = path + '/' + encodeURIComponent(edit.id);
			const [live, current] = await Promise.all([getComment(edit.id), api('GET', target)]);
			assertCurrent(issue, key, account);
			if (String(live?.id) !== edit.id || live.public !== true || live.author?.accountId !== account.user.id ||
				String(current?.id) !== edit.id || current.jsdPublic === false || current.author?.accountId !== account.user.id ||
				JSON.stringify(current.body) !== JSON.stringify(edit.original))
				throw new Error('The reply or its visibility changed. Reopen the request before editing.');
			result = await deliver(key, target, { body }, 'PUT');
		} else result = await deliver(key, path, { body });

		if (!result?.id || (edit && String(result.id) !== edit.id) || !sameSession(account)) throw unconfirmed(key);
		if (result.jsdPublic === false) throw new Error('Jira reports this reply is internal. Check the request before sending again.');
		const saved = await getComment(String(result.id)).catch(() => null);
		if (!saved || String(saved.id) !== String(result.id)) throw unconfirmed(key);
		confirmVisibility(key, saved, true);
	} finally {
		release();
	}
}
