import { hasRestrictions, withoutPrivateComments } from '#lib/shared/jira/issue-access.ts';
import { api, JiraError, type Me } from '#lib/shared/jira/api.ts';
import { holdUpdate } from '#lib/shared/helpers/update-lock.ts';
import { hideOnDenial, invalidateIssueRead, issues, put, readGuard } from './issue-reads.ts';
import { queue } from './queue.model.ts';
import { sameSession } from './service-request.ts';

export type SecurityLevel = { id: string; name: string };
type Ticket = { key: string; project: string };
type Visibility = Ticket & {
	id: string; level?: SecurityLevel | null; restricted: boolean;
};
export type IssueAccess = Visibility & { options: SecurityLevel[]; clear: boolean; reason?: string };
type RawLevel = { id?: number | string; name?: string; disabled?: boolean };
type RawIssue = {
	key?: string; id?: string;
	fields?: {
		project?: { key?: string };
		security?: RawLevel | null;
		issuerestriction?: { shouldDisplay?: boolean; issuerestrictions?: Record<string, unknown> };
	};
};

export class IssueAccessLost extends Error {
	constructor(key: string) {
		super('Jira no longer shows ' + key + '. Check its access in Jira.');
	}
}

function verify(account: Me) {
	if (account.kind !== 'cloud' || !sameSession(account)) throw new Error('Reopen the issue in the current Jira account.');
}

const path = (key: string) => 'api/3/issue/' + encodeURIComponent(key);
const changed = () => new Error('The issue, security levels or permissions changed. Reopen security to check them.');
const unconfirmed = () => new Error('Could not confirm the security level. Check the issue in Jira before retrying.');

function level(raw?: RawLevel | null): SecurityLevel | undefined {
	if (!raw || raw.disabled || !/^[1-9]\d*$/.test(String(raw.id)) || typeof raw.name !== 'string' || !raw.name.trim()) return;
	return { id: String(raw.id), name: raw.name };
}

// Only a denial from the issue itself proves lost visibility. Edit metadata and permissions may be unavailable to a reader.
async function visibility(account: Me, ticket: Ticket): Promise<Visibility> {
	verify(account);
	const { key, project } = ticket;
	const valid = readGuard(key);
	if (!/^[A-Z][A-Z0-9_]*-\d+$/i.test(key) || !project) throw changed();
	const issue = await api<RawIssue>('GET', path(key) + '?fields=project,security,issuerestriction').catch((e) => {
		verify(account);
		if (!valid()) throw changed();
		if (hideOnDenial(key, e)) throw new IssueAccessLost(key);
		throw new Error('Could not check issue security. Reconnect and try again.');
	});
	verify(account);
	if (!valid()) throw changed();
	const f = issue?.fields;
	if (issue?.key !== key || !issue.id || f?.project?.key !== project) throw changed();
	return {
		id: issue.id, key, project,
		// An omitted field is unknown. Only an explicit null means that no level is set.
		level: f.security === null ? null : level(f.security),
		restricted: hasRestrictions(f.issuerestriction)
	};
}

/** This field is specific to one issue, workflow step and account. Never use the per-type edit metadata cache. */
export async function loadIssueAccess(account: Me, ticket: Ticket): Promise<IssueAccess> {
	const valid = readGuard(ticket.key);
	const current = await visibility(account, ticket);
	if (!valid()) throw changed();
	const readOnly = (reason: string): IssueAccess => ({ ...current, reason, options: [], clear: false });
	const restrictions = 'Jira manages role restrictions separately. Check the issue in Jira.';
	if (current.restricted) return readOnly(restrictions);
	if (current.level === undefined) return readOnly('Jira did not return a security level for this issue.');
	verify(account);
	const [meta, access] = await Promise.all([
		api('GET', path(ticket.key) + '/editmeta').catch(() => undefined),
		api('GET', 'api/3/mypermissions?issueKey=' + encodeURIComponent(ticket.key) + '&permissions=EDIT_ISSUES,SET_ISSUE_SECURITY')
			.catch(() => undefined)
	]);
	verify(account);
	if (!valid()) throw changed();
	const field = meta?.fields?.security;
	const permissions = access?.permissions;
	if (meta?.fields?.issuerestriction) return readOnly(restrictions);
	if (!field || permissions?.EDIT_ISSUES?.havePermission !== true || permissions?.SET_ISSUE_SECURITY?.havePermission !== true)
		return readOnly('Check the edit screen and your Set issue security permission in Jira.');
	if (!Array.isArray(field.operations) || !field.operations.includes('set') || !Array.isArray(field.allowedValues))
		return readOnly('Jira did not offer editable security levels for this issue.');
	const options = (field.allowedValues as RawLevel[]).flatMap((raw) => level(raw) ?? []);
	if (new Set(options.map((opt) => opt.id)).size !== options.length)
		return readOnly('Jira returned conflicting security levels. Check the issue in Jira.');
	const clear = !!current.level && field.required === false;
	if (options.length === 0 && !clear) return readOnly('Jira did not offer any other security levels.');
	return { ...current, options, clear };
}

function allowed(access: IssueAccess, target: SecurityLevel | null) {
	return target === null ? access.clear : access.options.some((opt) => opt.id === target.id && opt.name === target.name);
}

// Update only the confirmed property. Leave the user's other edits and offline queue intact.
function remember(result: Visibility) {
	const current = issues.get()[result.key];
	if (!current || current.project.key !== result.project || result.level === undefined) return;
	invalidateIssueRead(result.key);
	const props = { ...current.props };
	if (result.level) props.security = { name: 'Security level', items: [{ text: result.level.name }] };
	else delete props.security;
	put({ ...withoutPrivateComments(current), props, detailed: undefined });
}

/** A level change can widen access or hide the issue from its author. Never queue or retry it. */
export async function changeIssueSecurity(account: Me, seen: IssueAccess, target: SecurityLevel | null) {
	if (!allowed(seen, target)) throw changed();
	const release = holdUpdate();
	try {
		const fresh = await loadIssueAccess(account, seen);
		verify(account);
		if (fresh.id !== seen.id || !allowed(fresh, target) || fresh.level?.id !== seen.level?.id || fresh.level?.name !== seen.level?.name)
			throw changed();
		if (queue.get().some((entry) => entry.key === seen.key))
			throw new Error('Sync pending edits to this issue before changing its security level.');
		let refused = false;
		try {
			await api('PUT', path(seen.key), { fields: { security: target ? { id: target.id } : null } });
		} catch (e) {
			refused = e instanceof JiraError && [400, 401, 403, 404, 409, 422].includes(e.status);
		}
		// Even a successful edit may revoke this account's access. Reconcile a lost acknowledgement the same way.
		verify(account);
		if (!refused) {
			invalidateIssueRead(seen.key);
			const issue = issues.get()[seen.key];
			if (issue) put({ ...withoutPrivateComments(issue), detailed: undefined });
		}
		const result = await visibility(account, seen).catch((e) => {
			if (e instanceof IssueAccessLost) throw e;
			throw unconfirmed();
		});
		verify(account);
		if (result.id !== seen.id || result.level === undefined || result.restricted) throw unconfirmed();
		remember(result);
		if (refused) throw new Error('Jira refused the security change. Check your permissions and the issue in Jira.');
		if (result.level?.id !== target?.id) throw unconfirmed();
		return result.level;
	} finally {
		release();
	}
}
