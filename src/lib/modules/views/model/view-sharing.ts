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

export async function grantAccess(account: Me, seen: Access, target: Audience) {
	// Never pass an arbitrary type through. Public and all-user grants replace existing shares.
	if (!target.id || seen.owner?.accountId !== account.user.id) throw new Error('Only the owner can share a view.');
	let permission;
	switch (target.type) {
		case 'project':
			if (!/^\d+$/.test(target.id)) throw new Error('Choose a space.');
			permission = { type: 'project', projectId: target.id, rights: 1 };
			break;
		case 'group': permission = { type: 'group', groupId: target.id, rights: 1 }; break;
		case 'user': permission = { type: 'user', accountId: target.id, rights: 1 }; break;
		default: throw new Error('Choose a person, space or group.');
	}
	const id = 'f-' + seen.id;
	const fresh = await loadSharing(account, id);
	const scope = sharingScope(fresh);
	if (!currentCloud(account) || fresh.owner?.accountId !== account.user.id || fresh.name !== seen.name ||
		fresh.jql !== seen.jql || scope !== sharingScope(seen) || (scope !== 'Private' && scope !== 'Shared'))
		throw new Error('This view changed. Reopen it to check access.');
	if (includesAudience(fresh, target)) return fresh;

	try {
		await api('POST', 'api/3/filter/' + fresh.id + '/permission', permission);
	} catch (e) {
		if (e instanceof JiraError && e.status === 403) throw new Error('Jira denied sharing. Check your permission to share dashboards and filters.');
		if (e instanceof JiraError && e.status === 400) throw new Error('Jira could not add this audience. Check the target in Jira.');
		throw new Error('Sharing could not be confirmed. Reopen the view to check access.');
	}
	const updated = await loadSharing(account, id).catch(() => null);
	if (!updated || !includesAudience(updated, target)) throw new Error('Sharing could not be confirmed. Reopen the view to check access.');
	return updated;
}
