import { atom } from 'nanostores';
import { me } from '#lib/modules/session/model/session.model.ts';
import { api, JiraError, type Me } from '#lib/shared/jira/api.ts';
import { sharingScope, type FilterSharing, type SharePermission } from '#lib/shared/jira/team-view.ts';
import { currentCloud } from './cloud-preference.ts';

// Keep only the label for display, never the ACL. Every dialog reads fresh Jira data.
export const viewScopes = atom<Record<string, ReturnType<typeof sharingScope>>>({});
me.listen((_, previous) => {
	if (!currentCloud(previous)) viewScopes.set({});
});

export function observeSharing(account: Me, filters: (FilterSharing & { id: string })[], snapshot = viewScopes.get()) {
	if (!currentCloud(account)) return;
	const scopes = { ...viewScopes.get() };
	let changed = false;
	for (const f of filters) {
		const id = 'f-' + f.id;
		const label = sharingScope(f);
		// A slower search must not undo the label just confirmed by the sharing dialog.
		if (label && scopes[id] === snapshot[id] && label !== scopes[id]) {
			scopes[id] = label;
			changed = true;
		}
	}
	if (changed) viewScopes.set(scopes);
}

export type Access = {
	id: string; name: string; jql: string;
	owner?: { accountId?: string; displayName?: string };
	sharePermissions: SharePermission[];
	editPermissions?: SharePermission[];
};
export type Audience = { type: 'project' | 'group' | 'user'; id: string; label: string; avatar?: string };

export function permissionName(p: SharePermission) {
	switch (p.type) {
		case 'project':
		case 'projectRole': {
			const space = p.project?.name ?? p.project?.key ?? 'Unknown space';
			const role = p.role || p.type === 'projectRole' ? ' · ' + (p.role?.name ?? 'Space role') : '';
			return 'Space · ' + space + role;
		}
		case 'group': return 'Group · ' + (p.group?.name ?? 'Unknown group');
		case 'user': return p.user?.displayName ?? 'Jira user';
		case 'authenticated':
		case 'loggedin': return 'Everyone signed in';
		case 'global': return 'Public';
		default: return 'Other Jira permission';
	}
}

export function includesAudience(access: Access, target: Audience) {
	return [...access.sharePermissions, ...(access.editPermissions ?? [])].some((p) => {
		if (p.type !== target.type) return false;
		if (target.type === 'user') return p.user?.accountId === target.id;
		if (target.type === 'group') return p.group?.groupId === target.id;
		return !p.role && String(p.project?.id) === target.id;
	});
}

export async function searchGroups(query: string): Promise<Audience[]> {
	const data = await api<{ groups: { name: string; groupId?: string }[] }>('GET',
		'api/3/groups/picker?maxResults=10&query=' + encodeURIComponent(query));
	return data.groups.flatMap((g) => g.groupId && g.name ? [{ type: 'group', id: g.groupId, label: g.name }] : []);
}

export async function loadSharing(account: Me, id: string) {
	if (!currentCloud(account) || !/^f-\d+$/.test(id)) throw new Error('Reopen the saved view.');
	const snapshot = viewScopes.get();
	const f = await api<Access>('GET', 'api/3/filter/' + id.slice(2));
	if (!currentCloud(account) || 'f-' + f.id !== id || typeof f.jql !== 'string' || typeof f.name !== 'string' ||
		!Array.isArray(f.sharePermissions) || (f.editPermissions != null && !Array.isArray(f.editPermissions)))
		throw new Error('Could not verify access in Jira. Reopen this view to try again.');
	observeSharing(account, [f], snapshot);
	return f;
}

/** A permission with a stable target. A space role must never become the whole space. */
export function audienceOf(p: SharePermission): Audience | undefined {
	if (p.role) return;
	const label = permissionName(p);
	switch (p.type) {
		case 'user': if (p.user?.accountId) return { type: 'user', id: p.user.accountId, label }; break;
		case 'project': if (p.project?.id && /^\d+$/.test(p.project.id)) return { type: 'project', id: String(p.project.id), label }; break;
		case 'group': if (p.group?.groupId) return { type: 'group', id: p.group.groupId, label };
	}
}

function identities(list: SharePermission[] = [], ids = false) {
	return list.map((p) => JSON.stringify([ids ? p.id : null, p.type, p.user?.accountId ?? p.user?.displayName,
		p.group?.groupId ?? p.group?.name, p.project?.id ?? p.project?.key, p.role?.id ?? p.role?.name, !!p.role])).sort();
}

// Jira can reorder grants and assign fresh permission IDs when updating editors. Compare
// identities before and after each change, checking IDs as well before mutating an existing row.
export function sameAccess(a: Access, b: Access, ids = true) {
	return a.id === b.id && a.name === b.name && a.jql === b.jql && a.owner?.accountId === b.owner?.accountId &&
		(['sharePermissions', 'editPermissions'] as const).every((key) =>
			(!ids || !!a[key] === !!b[key]) && JSON.stringify(identities(a[key], ids)) === JSON.stringify(identities(b[key], ids)));
}

function permission(target: Audience): SharePermission {
	if (!target.id?.trim()) throw new Error('Choose a person, space or group.');
	switch (target.type) {
		case 'project':
			if (!/^\d+$/.test(target.id)) throw new Error('Choose a space.');
			return { type: 'project', project: { id: target.id } };
		case 'group': return { type: 'group', group: { groupId: target.id } };
		case 'user': return { type: 'user', user: { accountId: target.id } };
		default: throw new Error('Choose a person, space or group.');
	}
}

export const canGrantEdit = (access: Access) =>
	Array.isArray(access.editPermissions) && access.editPermissions.every((p) => !!audienceOf(p));

export function canRevoke(access: Access, p: SharePermission) {
	if (!audienceOf(p) || !/^\d{1,20}$/.test(String(p.id)) || (typeof p.id === 'number' && !Number.isSafeInteger(p.id))) return false;
	return [...access.sharePermissions, ...(access.editPermissions ?? [])].filter((other) => String(other.id) === String(p.id)).length === 1;
}

const unconfirmed = () => new Error('Sharing could not be confirmed. Reopen the view to check access.');
async function changeAccess(account: Me, seen: Access, expected: Access, method: 'PUT' | 'DELETE' | 'POST', path: string, body?: object) {
	if (!account.user.id || seen.owner?.accountId !== account.user.id) throw new Error('Only the owner can share a view.');
	const id = 'f-' + seen.id;
	const fresh = await loadSharing(account, id);
	const scope = sharingScope(fresh);
	if (!currentCloud(account) || !sameAccess(seen, fresh) || (scope !== 'Private' && scope !== 'Shared'))
		throw new Error('This view changed. Reopen it to check access.');
	try {
		await api(method, 'api/3/filter/' + fresh.id + path, body);
	} catch (e) {
		if (e instanceof JiraError && e.status === 403) throw new Error('Jira denied sharing. Check your permission to share dashboards and filters.');
		if (e instanceof JiraError && e.status === 400) throw new Error('Jira rejected this change. Check the target in Jira.');
		throw unconfirmed();
	}
	const updated = await loadSharing(account, id).catch(() => null);
	if (!updated || !sameAccess(expected, updated, false)) throw unconfirmed();
	return updated;
}

export async function grantAccess(account: Me, seen: Access, target: Audience, edit = false) {
	const entry = permission(target);
	if (target.type === 'user' && target.id === account.user.id) throw new Error('The owner already has access.');
	if (edit) {
		// The additive permission endpoint documents read access. For editor grants Jira
		// exposes editPermissions on Update filter. Never rebuild a role or an unknown grant.
		if (!canGrantEdit(seen)) throw new Error('Jira did not return a complete, editable list of editors.');
		const editors = seen.editPermissions!;
		if (includesAudience({ ...seen, sharePermissions: [] }, target)) throw new Error('Already an editor.');
		const editPermissions = [...editors.map((p) => permission(audienceOf(p)!)), entry];
		return changeAccess(account, seen, { ...seen, editPermissions }, 'PUT', '', { name: seen.name, editPermissions });
	}
	if (includesAudience(seen, target)) throw new Error('Already shared with this audience.');
	const field = { project: 'projectId', group: 'groupId', user: 'accountId' }[target.type];
	return changeAccess(account, seen, { ...seen, sharePermissions: [...seen.sharePermissions, entry] }, 'POST', '/permission',
		{ type: target.type, [field]: target.id, rights: 1 });
}

export async function revokeAccess(account: Me, seen: Access, grant: SharePermission, edit: boolean) {
	const key = edit ? 'editPermissions' : 'sharePermissions';
	const list = seen[key];
	if (!list?.includes(grant) || !canRevoke(seen, grant)) throw new Error('Check this permission in Jira.');
	return changeAccess(account, seen, { ...seen, [key]: list.filter((p) => p !== grant) }, 'DELETE', '/permission/' + grant.id);
}
