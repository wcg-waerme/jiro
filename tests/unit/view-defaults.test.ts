import { afterEach, beforeEach, expect, test } from 'bun:test';
import { me } from '#lib/modules/session/model/session.model.ts';
import { validDefaults } from '#lib/shared/jira/view-defaults.ts';
import { canGrantEdit, canRevoke, sameAccess, type Access } from '#lib/modules/views/model/view-sharing.ts';
import { teamCatalog, teamViews } from '#lib/modules/views/model/team-views.ts';
import {
	choose, chosenFacets, chosenPeople, discardDisplay, displayDrafts, displays, personalLayouts,
	saveForEveryone, setDisplay, setFacets, sharedChanges
} from '#lib/modules/views/model/display.model.ts';

const id = 'f-38';
const account = { site: 'https://demo.invalid', user: { id: 'guest', name: 'Guest' }, sessionId: 'original', kind: 'cloud', oauth: true } as const;
const access: Access = {
	id: '38', name: 'Plan', jql: 'project = DEMO', owner: { accountId: 'guest' },
	sharePermissions: [{ id: 12, type: 'group', group: { groupId: 'demo' } }], editPermissions: []
};
const row = { id, name: access.name, jql: access.jql, owner: true, revision: 'original', favourite: false, defaults: { mode: 'board', facets: ['s:Open'] } } as const;
const original = me.get();

beforeEach(() => {
	me.set(account);
	teamCatalog.set({ [id]: { ...row, defaults: { ...row.defaults, facets: [...row.defaults.facets] } } });
});
afterEach(() => {
	me.set(original);
	personalLayouts.set({});
});

test('team defaults apply even without a sidebar icon, personal overrides and temporary settings shadow only their own fields', () => {
	expect(teamViews.get()[id]).toBeUndefined();
	expect(chosenFacets.get()[id]).toEqual(['s:Open']);
	personalLayouts.set({ [id]: { group: 'reporter', people: ['guest'] } });
	expect(displays.get()[id]).toEqual({ mode: 'board', group: 'reporter' });
	setDisplay(id, { mode: 'list' });
	setFacets(id, ['s:Done']);
	expect(sharedChanges(displayDrafts.get()[id])).toEqual({ mode: 'list', facets: ['s:Done'] });
	expect(chosenPeople.get()[id]).toEqual(['guest']);
	choose(id, ['other']);
	expect(sharedChanges(displayDrafts.get()[id])).toBeUndefined();
	discardDisplay(id);
	expect(displays.get()[id]).toEqual({ mode: 'board', group: 'reporter' });
	expect(chosenPeople.get()[id]).toEqual(['guest']);
	expect(chosenFacets.get()[id]).toEqual(['s:Open']);
});

test('a later team revision cannot be silently adopted by a pending change', async () => {
	setDisplay(id, { mode: 'list' });
	teamCatalog.set({ [id]: { ...teamCatalog.get()[id], revision: 'newer' } });
	setDisplay(id, { group: 'priority' });
	const change = displayDrafts.get()[id];
	expect(change.revision).toBe('original');
	await expect(saveForEveryone(id, change, access)).rejects.toThrow('view changed');
	expect(displayDrafts.get()[id]).toBe(change);
	me.set({ ...account, sessionId: 'new' });
	expect(displayDrafts.get()).toEqual({});
	expect(teamCatalog.get()).toEqual({});
});

test('shared defaults reject unknown properties, account IDs, invalid flags and unbounded selections', () => {
	expect(validDefaults({ mode: 'list', subgroup: 'reporter', show: ['key', 'labels'], facets: ['t:Bug', 's:In Review'] })).toBe(true);
	for (const bad of [null, [], {}, { mode: 'edit' }, { hierarchy: 1 }, { show: ['jql'] }, { jql: 'text ~ demo' }, { people: [] },
		{ facets: ['r:guest'] }, { facets: ['v:guest'] }, { facets: ['l:a', 'l:a'] }, { facets: ['m:' + 'x'.repeat(256)] }])
		expect(validDefaults(bad)).toBe(false);
});

test('compare every grant before mutation, including ID reuse, roles and editor visibility', () => {
	const grant = access.sharePermissions[0];
	expect(canRevoke(access, grant)).toBe(true);
	expect(canRevoke({ ...access, editPermissions: [grant] }, grant)).toBe(false);
	expect(canGrantEdit({ ...access, editPermissions: undefined })).toBe(false);
	const role = { id: 17, type: 'project', project: { id: '2' }, role: { id: 10, name: 'Manager' } };
	expect(canRevoke(access, role)).toBe(false);
	expect(canGrantEdit({ ...access, editPermissions: [role] })).toBe(false);
	expect(sameAccess(access, { ...access, sharePermissions: [{ ...grant, id: 16 }] })).toBe(false);
	expect(sameAccess(access, { ...access, sharePermissions: [{ ...grant, group: { groupId: 'other' } }] })).toBe(false);
	expect(sameAccess({ ...access, sharePermissions: [role, grant] }, { ...access, sharePermissions: [grant, role] })).toBe(true);
});
