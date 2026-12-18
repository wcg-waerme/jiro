import { api, JiraError, type Issue, type Me } from '#lib/shared/jira/api.ts';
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

/** An older queued Jira comment has no intended JSM audience. The issue may have moved in the meantime. */
export async function ordinaryCommentTarget(key: string) {
	const current = await api('GET', `api/2/issue/${encodeURIComponent(key)}?fields=project`);
	const project = current?.fields?.project;
	return current?.key === key && !!project?.key && (await resolveKind({ key: project.key, type: project.projectTypeKey })) === 'ordinary';
}

/** A service project also has issues without a customer request. Check the actual request and this user's rights. */
export async function requestAccess(issue: Ticket, account: Me): Promise<RequestAccess> {
	if (!sameSession(account)) return 'unknown';
	try {
		const type = await resolveKind(issue.project);
		if (!sameSession(account)) return 'unknown';
		if (type !== 'service') return type;
		const [ticket, rights] = await Promise.all([
			api('GET', request(issue.key)),
			api('GET', `api/2/mypermissions?issueKey=${encodeURIComponent(issue.key)}&permissions=ADD_COMMENTS,SERVICEDESK_AGENT`)
		]);
		if (!sameSession(account) || ticket?.issueKey !== issue.key || !ticket.serviceDeskId) return 'unknown';
		const p = rights?.permissions;
		return p?.ADD_COMMENTS?.havePermission === true && p?.SERVICEDESK_AGENT?.havePermission === true ? 'agent' : 'denied';
	} catch (e) {
		return e instanceof JiraError && [403, 404].includes(e.status) ? 'denied' : 'unknown';
	}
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

/**
 * JSM accepts a string and an explicit public flag. Never fall back to Jira's
 * ordinary comments or enqueue customer correspondence for automatic replay.
 */
export async function postRequestComment(issue: Ticket, account: Me, audience: RequestAudience, body: string): Promise<void> {
	if (!body.trim() || (audience !== 'internal' && audience !== 'public')) throw new Error('Choose a recipient and enter a message.');
	const { key } = issue;
	if ((await requestAccess(issue, account)) !== 'agent' || !sameSession(account) || issue.key !== key)
		throw new Error('Could not verify access to this request. Nothing was sent.');
	const payload = { body, public: audience === 'public' };
	const uncertain = new Error(`Jira did not confirm delivery on ${key}. Check the request before sending again.`);
	const result = await api('POST', `${request(key)}/comment`, payload).catch((e) => {
		if (e instanceof JiraError && e.status >= 400 && e.status < 500) throw e;
		throw uncertain;
	});
	if (typeof result?.public === 'boolean' && result.public !== payload.public)
		throw new Error(result.public
			? `Jira reports your note on ${key} is visible to customers. Check the request immediately.`
			: `Jira reports your reply on ${key} is internal. Check the request before sending again.`);
	if (!result?.id || result.public !== payload.public) throw uncertain;
}
