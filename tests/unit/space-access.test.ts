import { afterEach, beforeEach, expect, test } from 'bun:test';
import { changeSpaceMember, loadSpaceAccess, loadSpaceRole, spaceAccessUrl } from '#lib/modules/views/model/space-access.model.ts';
import { changeIssueSecurity, IssueAccessLost, loadIssueAccess } from '#lib/modules/issue/model/issue-security.model.ts';
import { lists } from '#lib/modules/views/model/navigation.model.ts';
import { sync } from '#lib/modules/views/model/view-sync.model.ts';
import { readGuard } from '#lib/modules/issue/model/issue-reads.ts';
import { invalidateIssueRead, issues } from '#lib/modules/issue/model/issue.model.ts';
import { queue } from '#lib/modules/issue/model/queue.model.ts';
import { me } from '#lib/modules/session/model/session.model.ts';
import { normalize } from '#lib/shared/jira/api.ts';
import { updateLocks } from '#lib/shared/helpers/update-lock.ts';

const account = { kind: 'cloud' as const, site: 'https://roles.invalid', user: { id: 'm', name: 'Me' }, sessionId: 'original' };
const ticket = { key: 'APP-7', project: 'APP' };
const user = { type: 'user' as const, id: 'id:1+5', label: 'Alex' };
const group = { type: 'group' as const, id: 'ops-group', label: 'Operators' };
const level = { id: '61', name: 'Review team' };
const role = { name: 'Editors', id: 45 };
const snapshot = () => ({ fetch, me: me.get(), issues: issues.get(), queue: queue.get(), locks: updateLocks.get() });
let initial: ReturnType<typeof snapshot>;
beforeEach(() => {
	initial = snapshot();
	me.set(account);
	issues.set({ 'APP-7': normalize({ key: ticket.key, fields: { project: { key: 'APP', name: 'Application' }, status: { id: '1', name: 'Open' } } }) });
	queue.set([]);
});
afterEach(() => {
	globalThis.fetch = initial.fetch;
	me.set(initial.me);
	issues.set(initial.issues);
	queue.set(initial.queue);
	expect(updateLocks.get()).toBe(initial.locks);
});

function fixture() {
	const state = {
		admin: true, incomplete: false, permit: true, moved: false, loseAccess: false, team: false, membership: false, ignore: false, lostReply: false,
		incompleteLevel: false, changeSession: false, readOnly: false, switched: false, refuse: false, restricted: false,
		security: null as typeof level | null | undefined, edit: { required: false, operations: ['set'], allowedValues: [level] },
		writes: [] as unknown[], reads: [] as string[]
	};
	globalThis.fetch = (async (input: string, init: RequestInit) => {
		const url = new URL(input, account.site);
		const path = url.pathname.split('/api/3/')[1];
		const json = (v: unknown, status = 200) => Response.json(v, { status });
		if (init.method === 'GET') state.reads.push(path);
		else {
			state.writes.push({ method: init.method, path, body: init.body ? JSON.parse(String(init.body)) : url.search });
			if (state.refuse) return json({}, 403);
			if (!state.ignore) {
				if (init.method === 'PUT') state.security = JSON.parse(String(init.body)).fields.security ? level : null;
				else state.membership = init.method === 'POST';
			}
			if (state.lostReply) throw new TypeError('disconnected');
			return json({});
		}
		if (path === 'mypermissions') return json({ permissions: {
			ADMINISTER_PROJECTS: { havePermission: state.admin }, SET_ISSUE_SECURITY: { havePermission: state.permit },
			EDIT_ISSUES: { havePermission: true }
		} });
		if (path === 'project/APP') return json({
			id: '15', key: 'APP', projectTypeKey: 'software', style: state.team ? 'next-gen' : 'classic', isPrivate: true
		});
		if (path === 'project/15/permissionscheme') return json({ name: 'Standard', permissions: [
			{ permission: 'BROWSE_PROJECTS', holder: { type: 'projectRole', parameter: '45' } },
			{ permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: 'Operators', value: 'ops-group' } },
			{ permission: 'CREATE_ISSUES', holder: { type: 'anyone' } }
		] });
		const selected = {
			...role, roleConfigurable: !state.readOnly,
			...(state.team && { scope: { type: 'PROJECT', project: { id: '15' } } })
		};
		if (path === 'project/15/roledetails') return json([selected, { id: 46, name: 'Other', scope: { type: 'PROJECT', project: { id: '21' } } }]);
		if (path === 'project/15/role/45') {
			if (state.changeSession) me.set({ ...account, sessionId: 'newer' });
			return json({ ...selected, actors: [
				{ actorGroup: { groupId: state.incomplete ? undefined : group.id, name: group.label } },
				...(state.membership ? [{ displayName: user.label, actorUser: { accountId: user.id } }] : [])
			] });
		}
		if (path === 'issue/APP-7/editmeta') {
			if (state.changeSession) me.set({ ...account, sessionId: 'newer' });
			return state.readOnly ? json({}, 403) : json({ fields: { security: state.edit } });
		}
		if (path === 'issue/APP-7') {
			if (state.loseAccess && state.security) return json({}, 404);
			return json({ key: ticket.key, id: state.switched ? '200' : '100', fields: {
				project: { key: state.moved ? 'OTHER' : 'APP' }, security: state.incompleteLevel && state.writes.length ? undefined : state.security,
				issuerestriction: { issuerestrictions: state.restricted ? { projectrole: [{ restrictionValue: '45' }] } : {} }
			} });
		}
		throw new Error('Unexpected request');
	}) as typeof fetch;
	return state;
}

test('space access lists real browse grants and changes individual role bindings by stable ID', async () => {
	const state = fixture();
	const info = await loadSpaceAccess(account, 'APP');
	expect(info.scheme?.browse).toEqual(['Role · Editors', 'Group · Operators']);
	const before = await loadSpaceRole(account, info, 45);
	expect(before.members).toEqual([group]);
	state.lostReply = true;
	const added = await changeSpaceMember(account, info, before, user, true);
	expect(added.role.members).toEqual([group, user]);
	const removed = await changeSpaceMember(account, info, added.role, user, false);
	expect(removed.role.members).toEqual([group]);
	expect(state.writes).toEqual([
		{ method: 'POST', path: 'project/15/role/45', body: { user: [user.id] } },
		{ method: 'DELETE', path: 'project/15/role/45', body: '?user=id%3A1%2B5' }
	]);
});

test('team-managed access uses scoped roles and never infers an access level from isPrivate', async () => {
	const state = fixture();
	state.team = true;
	const info = await loadSpaceAccess(account, 'APP');
	expect(info.management).toBe('team');
	expect(info.roles?.map((r) => r.id)).toEqual([45]);
	expect(state.reads).not.toContain('project/15/permissionscheme');
	expect(spaceAccessUrl(account.site, 'APP', info)).toBe(account.site + '/jira/software/projects/APP/settings/access');
	state.admin = false;
	expect((await loadSpaceAccess(account, 'APP')).roles).toBeUndefined();
});

test('role changes reject stale permissions, immutable roles and a changed login before sending', async () => {
	const state = fixture();
	const info = await loadSpaceAccess(account, 'APP');
	const selected = await loadSpaceRole(account, info, 45);
	for (const flag of ['admin', 'readOnly', 'changeSession'] as const) {
		state[flag] = !state[flag];
		await expect(changeSpaceMember(account, info, selected, user, true)).rejects.toThrow();
		state[flag] = !state[flag];
	}
	expect(state.writes).toHaveLength(0);
});

test('removing a member cannot report success from an incomplete role', async () => {
	const state = fixture();
	const info = await loadSpaceAccess(account, 'APP');
	const selected = await loadSpaceRole(account, info, 45);
	state.incomplete = true;
	await expect(changeSpaceMember(account, info, selected, group, false)).rejects.toThrow('Space access changed');
	expect(state.writes).toHaveLength(0);
});

test('membership must match the fresh read, and a denied write is never replayed', async () => {
	const state = fixture();
	const info = await loadSpaceAccess(account, 'APP');
	const selected = await loadSpaceRole(account, info, 45);
	state.ignore = true;
	await expect(changeSpaceMember(account, info, selected, user, true)).rejects.toThrow('could not confirm');
	state.refuse = true;
	await expect(changeSpaceMember(account, info, selected, user, true)).rejects.toThrow('refused');
	const oauth = { ...account, oauth: true };
	await expect(changeSpaceMember(oauth, info, selected, user, true)).rejects.toThrow('Space access changed');
	expect(state.writes).toHaveLength(2);
	me.set(oauth);
	await expect(changeSpaceMember(oauth, info, selected, user, true)).rejects.toThrow('reconnect');
	expect(state.writes).toHaveLength(3);
	expect(queue.get()).toEqual([]);
});

test('issue security confirms, reconciles and clears only an explicitly optional field', async () => {
	const state = fixture();
	const access = await loadIssueAccess(account, ticket);
	state.lostReply = true;
	await changeIssueSecurity(account, access, level);
	expect(issues.get()[ticket.key].props?.security.items[0].text).toBe(level.name);
	const restricted = await loadIssueAccess(account, ticket);
	state.edit.required = true;
	await expect(changeIssueSecurity(account, restricted, null)).rejects.toThrow('changed');
	state.edit.required = false;
	await changeIssueSecurity(account, restricted, null);
	expect(issues.get()[ticket.key].props?.security).toBeUndefined();
	expect(state.writes).toEqual([
		{ method: 'PUT', path: 'issue/APP-7', body: { fields: { security: { id: '61' } } } },
		{ method: 'PUT', path: 'issue/APP-7', body: { fields: { security: null } } }
	]);
});

test('role restrictions, missing metadata, omitted values and stale permissions cannot widen access', async () => {
	const state = fixture();
	const access = await loadIssueAccess(account, ticket);
	for (const flag of ['readOnly', 'restricted', 'permit', 'moved', 'switched'] as const) {
		state[flag] = !state[flag];
		await expect(changeIssueSecurity(account, access, level)).rejects.toThrow();
		state[flag] = !state[flag];
	}
	state.security = undefined;
	await expect(changeIssueSecurity(account, access, level)).rejects.toThrow();
	state.security = null;
	state.edit.operations = [];
	await expect(changeIssueSecurity(account, access, level)).rejects.toThrow();
	state.edit.operations = ['set'];
	state.edit.allowedValues = [];
	await expect(changeIssueSecurity(account, access, level)).rejects.toThrow();
	state.edit.allowedValues = [level, { ...level, name: 'Conflicting' }];
	await expect(changeIssueSecurity(account, access, level)).rejects.toThrow();
	state.edit.allowedValues = [level];
	state.changeSession = true;
	await expect(changeIssueSecurity(account, access, level)).rejects.toThrow();
	expect(state.writes).toHaveLength(0);
	expect(issues.get()[ticket.key]).toBeDefined();
});

test('a level change with lost visibility drops the stale issue, preserving all pending edits', async () => {
	const state = fixture();
	const access = await loadIssueAccess(account, ticket);
	state.loseAccess = true;
	const pending = { key: 'APP-9', label: 'Edit', body: {}, method: 'PUT', path: 'api/2/issue/APP-9' };
	queue.set([{ ...pending, key: ticket.key }]);
	await expect(changeIssueSecurity(account, access, level)).rejects.toThrow('pending');
	queue.set([pending]);
	await expect(changeIssueSecurity(account, access, level)).rejects.toThrow(IssueAccessLost);
	expect(issues.get()[ticket.key]).toBeUndefined();
	expect(state.writes).toHaveLength(1);
	expect(queue.get()).toEqual([pending]);
});

test('a possibly accepted level change invalidates old reads even when verification omits the level', async () => {
	const state = fixture();
	const access = await loadIssueAccess(account, ticket);
	const key = ticket.key;
	const comment = { id: '1', author: { accountId: 'other' }, created: '2026-03-01T10:00:00Z', body: 'Public', jsdPublic: true };
	const comments = [comment, { ...comment, id: '2', body: 'Private', jsdPublic: false }];
	issues.set({ [key]: normalize({ key, fields: { project: { key: 'APP' }, status: { id: '1', name: 'Open' }, comment: { comments, total: 2 } } }) });
	const valid = readGuard(key);
	state.incompleteLevel = true;
	state.lostReply = true;
	await expect(changeIssueSecurity(account, access, level)).rejects.toThrow('Could not confirm');
	expect(state.security).toEqual(level);
	expect(issues.get()[key].comments?.map(c => c.id)).toEqual(['1']);
	expect(valid()).toBe(false);
	expect(queue.get()).toEqual([]);
});

test('failed or unconfirmed security writes stay out of the offline queue', async () => {
	const state = fixture();
	const access = await loadIssueAccess(account, ticket);
	state.refuse = true;
	await expect(changeIssueSecurity(account, access, level)).rejects.toThrow('refused');
	state.refuse = false;
	state.ignore = true;
	await expect(changeIssueSecurity(account, access, level)).rejects.toThrow('Could not confirm');
	expect(issues.get()[ticket.key]).toBeDefined();
	expect(queue.get()).toEqual([]);
	expect(state.writes).toHaveLength(2);
});

test('a late search cannot restore a denied issue or its list entry', async () => {
	const view = { id: 'security-check', name: 'Restricted', jql: 'project = APP' };
	const started = Promise.withResolvers<void>();
	const reply = Promise.withResolvers<Response>();
	globalThis.fetch = (async (input: string) => {
		if (!input.includes('search')) return Response.json([]);
		started.resolve();
		return (await reply.promise).clone();
	}) as typeof fetch;
	const request = sync(view, true);
	await started.promise;
	invalidateIssueRead(ticket.key);
	issues.set({});
	reply.resolve(Response.json({ isLast: true, issues: [{ key: ticket.key, fields: {
		updated: '2026-01-01', project: { key: 'APP' }, status: { id: '1', name: 'Open' }
	} }] }));
	await request;
	expect(issues.get()[ticket.key]).toBeUndefined();
	expect(lists.get()[view.id]).toBeUndefined();
});
