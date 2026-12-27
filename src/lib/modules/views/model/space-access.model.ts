import { api, JiraError, type Me } from '#lib/shared/jira/api.ts';
import { holdUpdate } from '#lib/shared/helpers/update-lock.ts';
import { suspendCommentAccess } from '#lib/modules/issue/model/issue.model.ts';
import { currentCloud } from './cloud-preference.ts';

type Project = { id: string; key: string; style?: string; simplified?: boolean; projectTypeKey?: string };
type Scope = { type?: string; project?: { id?: string } };
type Role = { id: number; name: string; admin?: boolean; type?: string; roleConfigurable?: boolean; scope?: Scope };
type Actor = { displayName?: string; actorUser?: { accountId?: string }; actorGroup?: { groupId?: string; displayName?: string; name?: string } };
type Grant = { permission: string; holder?: { type: string; parameter?: string; value?: string; projectRole?: Role; user?: { displayName?: string } } };
type Scheme = { name?: string; permissions?: Grant[] };

export type SpaceMember = { type: 'user' | 'group'; id: string; label: string; avatar?: string };
export type SpaceRole = Role & { members: SpaceMember[]; incomplete: boolean; editable: boolean };
export type SpaceAccessInfo = {
	id: string; key: string; type?: string; management: 'company' | 'team' | 'unknown';
	admin?: boolean; roles?: Role[]; scheme?: { name: string; browse?: string[] };
};

const changed = () => new Error('Space access changed. Refresh and check the role in Jira.');
const projectPath = (id: string) => 'api/3/project/' + encodeURIComponent(id);
const validId = (id: string | number) => /^[1-9]\d*$/.test(String(id));

/** isPrivate describes this caller's visibility. It does not report a team's Open, Limited or Private setting. */
function management(p: Project): SpaceAccessInfo['management'] {
	if (p.style === 'next-gen' || p.style == null && p.simplified === true) return 'team';
	if (p.style === 'classic' || p.style == null && p.simplified === false) return 'company';
	return 'unknown';
}

export function spaceAccessUrl(site: string, key: string, info?: SpaceAccessInfo) {
	const project = encodeURIComponent(key);
	if (info?.management === 'company') return site + '/plugins/servlet/project-config/' + project + '/permissions';
	if (info?.management === 'team') {
		if (info.type === 'software') return site + '/jira/software/projects/' + project + '/settings/access';
		if (info.type === 'service_desk') return site + '/jira/servicedesk/projects/' + project + '/settings/access';
	}
	return site + '/browse/' + project;
}

async function project(account: Me, key: string) {
	if (!currentCloud(account) || !/^[A-Z][A-Z0-9_]*$/i.test(key)) throw changed();
	const p = await api<Project>('GET', projectPath(key));
	if (!currentCloud(account) || p?.key !== key || !validId(p.id)) throw changed();
	return { id: String(p.id), key, type: p.projectTypeKey, management: management(p) };
}

async function administer(id: string) {
	const result = await api('GET', 'api/3/mypermissions?projectId=' + id + '&permissions=ADMINISTER_PROJECTS,ADMINISTER');
	const permissions = result?.permissions;
	const rights = [permissions?.ADMINISTER_PROJECTS?.havePermission, permissions?.ADMINISTER?.havePermission];
	if (rights.includes(true)) return true;
	return rights.includes(false) ? false : undefined;
}

function browse(grant: Grant, roles: Role[]) {
	const h = grant.holder;
	const id = h?.value ?? h?.parameter;
	switch (h?.type) {
		case 'anyone': return 'Anyone, including anonymous visitors';
		case 'applicationRole': return id ? 'App users · ' + id : 'Signed-in users';
		case 'group': return 'Group · ' + (h.parameter || id || 'Unknown group');
		case 'projectRole': return 'Role · ' + (h.projectRole?.name ?? roles.find((r) => String(r.id) === id)?.name ?? id ?? 'Unknown role');
		case 'projectLead': return 'Space lead';
		case 'user': return h.user?.displayName ?? 'Individual Jira user';
		case 'assignee': return 'Current assignee';
		case 'reporter': return 'Reporter';
		case 'sd.customer.portal.only': return 'Customers via the service portal';
		case 'groupCustomField': return 'Groups in a custom field';
		case 'userCustomField': return 'People in a custom field';
		default: return 'Other Jira permission';
	}
}

// A team-managed role belongs to this project. A global role in the same response doesn't confer team access.
function inSpace(space: SpaceAccessInfo, role: Role) {
	if (role.scope?.type === 'PROJECT') return String(role.scope.project?.id) === space.id;
	return space.management !== 'team';
}

async function rolesFor(space: SpaceAccessInfo) {
	const rows = await api<Role[]>('GET', projectPath(space.id) + '/roledetails?excludeConnectAddons=true&excludeOtherServiceRoles=true');
	if (!Array.isArray(rows) || new Set(rows.map((r) => r?.id)).size !== rows.length) throw changed();
	return rows.filter((r) => validId(r?.id) && r.name && (!r.type || r.type === 'DEFAULT') && inSpace(space, r))
		.sort((a, b) => Number(!!a.admin) - Number(!!b.admin) || a.name.localeCompare(b.name));
}

export async function loadSpaceAccess(account: Me, key: string): Promise<SpaceAccessInfo> {
	const space: SpaceAccessInfo = await project(account, key);
	space.admin = await administer(space.id).catch(() => undefined);
	if (!currentCloud(account)) throw changed();
	if (!space.admin) return space;
	const [roles, scheme] = await Promise.all([
		rolesFor(space).catch(() => undefined),
		space.management === 'company' ? api<Scheme>('GET', projectPath(space.id) + '/permissionscheme?expand=permissions,projectRole,group,user')
			.catch(() => undefined) : undefined
	]);
	if (!currentCloud(account)) throw changed();
	space.roles = roles;
	if (scheme?.name) {
		const grants = Array.isArray(scheme.permissions) ? scheme.permissions.filter((g) => g?.permission === 'BROWSE_PROJECTS') : undefined;
		space.scheme = { name: scheme.name, browse: grants?.map((g) => browse(g, roles ?? [])) };
	}
	return space;
}

function member(actor: Actor): SpaceMember[] {
	const group = actor.actorGroup;
	const name = actor.displayName || group?.displayName || group?.name;
	if (name && group?.groupId && !actor.actorUser) return [{ type: 'group', id: group.groupId, label: name }];
	if (name && actor.actorUser?.accountId && !group) return [{ type: 'user', id: actor.actorUser.accountId, label: name }];
	return [];
}

export async function loadSpaceRole(account: Me, space: SpaceAccessInfo, id: number): Promise<SpaceRole> {
	const selected = space.roles?.find((r) => r.id === id);
	if (!currentCloud(account) || !space.admin || !selected || !validId(id) || !validId(space.id)) throw changed();
	const data = await api<Role & { actors: Actor[] }>('GET', projectPath(space.id) + '/role/' + id);
	if (!currentCloud(account) || data?.id !== id || data.name !== selected.name || !inSpace(space, data) || !Array.isArray(data.actors)) throw changed();
	const members = data.actors.flatMap(member);
	if (new Set(members.map((m) => m.type + m.id)).size !== members.length) throw changed();
	return {
		...selected, members, incomplete: members.length !== data.actors.length,
		admin: data.admin || selected.admin,
		editable: selected.roleConfigurable !== false && data.roleConfigurable !== false && space.management !== 'unknown'
	};
}

export const hasSpaceMember = (role: SpaceRole, target: SpaceMember) =>
	role.members.some((m) => m.type === target.type && m.id === target.id);

/** Change only the selected binding. Replacing the list would overwrite concurrent edits and hidden actors. */
export async function changeSpaceMember(account: Me, space: SpaceAccessInfo, role: SpaceRole, target: SpaceMember, add: boolean) {
	if (!space.admin || !role.editable || !target.id || !['user', 'group'].includes(target.type)) throw changed();
	const release = holdUpdate();
	try {
		const fresh = await loadSpaceAccess(account, space.key);
		if (!fresh.admin) throw new Error('Jira could not confirm your admin permission. Check space access in Jira.');
		if (fresh.id !== space.id || fresh.management !== space.management) throw changed();
		const before = await loadSpaceRole(account, fresh, role.id);
		if (!currentCloud(account) || before.name !== role.name || !!before.admin !== !!role.admin || !before.editable) throw changed();
		if (hasSpaceMember(before, target) === add) {
			if (!add && before.incomplete) throw changed();
			return { space: fresh, role: before };
		}

		const path = projectPath(fresh.id) + '/role/' + role.id;
		const field = target.type === 'group' ? 'groupId' : 'user';
		try {
			if (add) await api('POST', path, { [field]: [target.id] });
			else await api('DELETE', path + '?' + new URLSearchParams({ [field]: target.id }));
		} catch (e) {
			if (account.oauth && e instanceof JiraError && [401, 403].includes(e.status))
				throw new Error('Jira refused this change. Check your admin permissions. Older Atlassian logins may need to reconnect to grant role access.');
			if (e instanceof JiraError && [400, 401, 403, 404].includes(e.status))
				throw new Error('Jira refused this change. Check the role, admin permissions and app access.');
			// A lost response can still mean the change took effect. Verify once without replaying it.
		}
		// A group may include this account. Even a lost acknowledgement
		// can mean that our visibility changed.
		if (currentCloud(account) && (target.type === 'group' || target.id === account.user.id))
			suspendCommentAccess(space.key);
		const after = await loadSpaceRole(account, fresh, role.id).catch(() => undefined);
		if (!after || hasSpaceMember(after, target) !== add || (!add && after.incomplete))
			throw new Error('Jira could not confirm the role change. Check membership in Jira before retrying.');
		return { space: fresh, role: after };
	} finally {
		release();
	}
}
