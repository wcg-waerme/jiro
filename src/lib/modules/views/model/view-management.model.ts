import { computed } from 'nanostores';
import * as db from '#lib/shared/db/db.ts';
import { api, JiraError, type View } from '#lib/shared/jira/api.ts';
import type { FilterSharing } from '#lib/shared/jira/team-view.ts';
import { me } from '#lib/modules/session/model/session.model.ts';
import { sameSession } from '#lib/modules/issue/model/service-request.ts';
import { teamCatalog } from './team-views.ts';
import { loadSharing, observeSharing, viewScopes } from './view-sharing.ts';
import { chosenFacets, chosenPeople, displays, saveLayout, withFilter } from './display.model.ts';
import { favoriteGroups, savePin } from './favorites.model.ts';
import { asJql, drafts, oneLine } from './search.model.ts';
import { reviewerField } from './fields.model.ts';
import { boards, catalog, filters, type SavedFilter } from './navigation.model.ts';

const keepFilters = (f: SavedFilter[]) => (filters.set(f), db.set('filters', f));
const rememberFilter = (v: SavedFilter) => keepFilters([...filters.get().filter((x) => x.id !== v.id), v]);

// These flags are optional and read-only. Jiro never changes a space or a board to set a personal star.
export const jiraStars = computed([catalog, boards], (site, allBoards) => {
	const ids = new Set<string>();
	for (const p of site?.projects ?? []) if (p.favourite === true) ids.add('p-' + p.key);
	for (const b of allBoards) if (b.board?.favourite === true) ids.add(b.id);
	return ids;
});

export function favoriteAction(pinned: boolean, native: boolean) {
	if (native) return pinned ? 'Hide from Jiro Favorites' : 'Show in Jiro Favorites';
	return pinned ? 'Remove from Favorites' : 'Add to Favorites';
}

export const moveFavorite = (id: string, folder: string | null) => savePin(id, folder, jiraStars.get().has(id));

/** Jira owns filter stars. Personal folders only place them, so an old folder cannot resurrect a removed star. */
export const favoriteIds = computed([filters, jiraStars, favoriteGroups], (saved, stars, groups) => {
	const ids = new Set(stars);
	for (const f of saved) if (f.favourite !== false) ids.add(f.id);
	for (const id of groups?.flatMap((g) => g.ids) ?? []) {
		if (id.startsWith('!')) ids.delete(id.slice(1));
		else if (!id.startsWith('f-') && !id.startsWith('~')) ids.add(id);
	}
	return ids;
});

export async function saveFilter(name: string, jql: string, favorite = false): Promise<View> {
	const account = me.get();
	// Request a private filter explicitly. The site default can be wider.
	const permissions = account?.kind === 'cloud' ? { sharePermissions: [], editPermissions: [] } : {};
	const f = await api('POST', 'api/2/filter', { name, jql, favourite: favorite, ...permissions });
	if (!sameSession(account)) throw new Error('Your session changed.');
	observeSharing(account, [f]);
	const v = { id: `f-${f.id}`, name: f.name ?? name, jql: f.jql ?? jql, favourite: f.favourite ?? favorite };
	rememberFilter(v);
	return v;
}

/** Opening a shared Jira filter in Quick find never adds it to the user's favorites. */
export function openFilter(v: View) {
	if (!filters.get().some((f) => f.id === v.id)) rememberFilter({ id: v.id, name: v.name, jql: v.jql, favourite: false });
}

/** Jira's filters with that in their name: the user's and those shared with them, favourite or not. */
export async function findFilters(name: string): Promise<View[]> {
	const account = me.get();
	const snapshot = viewScopes.get();
	const expand = account?.kind === 'cloud' ? 'jql,sharePermissions,editPermissions' : 'jql';
	const r = await api('GET', `api/2/filter/search?filterName=${encodeURIComponent(name)}&expand=${expand}&maxResults=10`);
	if (!sameSession(account)) return [];
	observeSharing(account, r.values, snapshot);
	return r.values.map((f: any) => ({ id: `f-${f.id}`, name: f.name, jql: f.jql ?? '' }));
}

export async function toggleFavorite(v: View) {
	const remove = favoriteIds.get().has(v.id);
	if (!v.id.startsWith('f-')) return moveFavorite(v.id, remove ? null : '');
	const n = v.id.slice(2);
	// Removing a star never deletes the Jira filter or edits its query.
	await api(remove ? 'DELETE' : 'PUT', me.get()?.kind === 'server' ? `api/1.0/filters/${n}/favourite` : `api/2/filter/${n}/favourite`);
	if (!remove && !filters.get().some((f) => f.id === v.id))
		rememberFilter({ id: v.id, name: v.name, jql: v.jql, favourite: true });
	else keepFilters(filters.get().map((f) => f.id === v.id ? { ...f, favourite: !remove } : f));
	if (remove && favoriteGroups.get()?.some((g) => g.ids.includes(v.id))) await moveFavorite(v.id, null);
}

export const toggleIssueFavorite = (key: string) => toggleFavorite({ id: `i-${key}`, name: key, jql: '' });

export async function discoverFilters() {
	const before = filters.get();
	const account = me.get();
	const cloud = account?.kind === 'cloud';
	const snapshot = viewScopes.get();
	type Filter = FilterSharing & { id: string; name: string; jql?: string; favourite?: boolean };
	let all: Filter[] | undefined;
	try {
		if (cloud) all = await api('GET', 'api/2/filter/my?includeFavourites=true&expand=jql,favourite,sharePermissions,editPermissions');
	} catch (e) {
		if (!(e instanceof JiraError && [403, 404].includes(e.status))) throw e;
	}
	// Older Server/DC versions can only list favorites. Keep the cached Jira filters created in this app.
	const result: Filter[] = all ?? await api('GET', 'api/2/filter/favourite');
	if (!sameSession(account) || before !== filters.get()) return;
	const found: SavedFilter[] = result.map((f) => ({ id: `f-${f.id}`, name: f.name, jql: f.jql ?? '', favourite: all ? !!f.favourite : true }));
	if (!all) found.push(...before.filter((f) => f.favourite === false && !found.some((x) => x.id === f.id)));
	// Jira omits unstarred shared filters from "my". Check the open route before replacing its list.
	const id = location.pathname.match(/^\/(f-\d+)(?:\/|$)/)?.[1];
	if (all && id && !found.some((f) => f.id === id)) {
		try {
			const f = await api<Filter>('GET', 'api/2/filter/' + id.slice(2) + '?expand=jql,favourite,sharePermissions,editPermissions');
			if ('f-' + f.id === id && f.jql) {
				result.push(f);
				found.push({ id, name: f.name, jql: f.jql, favourite: !!f.favourite });
			}
		} catch (e) {
			if (!(e instanceof JiraError && [403, 404].includes(e.status))) throw e;
		}
		if (!sameSession(account) || before !== filters.get()) return;
	}
	observeSharing(account, result, snapshot);
	keepFilters(found);
}

/** Views saved in this browser before Jiro kept them as Jira filters: made filters on the next discover, then dropped. */
let legacy: View[] = [];
export const adoptViews = (v: View[] = []) => (legacy = v);

/** Each legacy view as a favourite filter, its Filter folded into its JQL and its Display carried over. */
export async function migrate() {
	// A later policy change must not publish a previously held query.
	while (legacy.length && db.canCache() && !me.get()?.oauth) {
		const old = legacy[0];
		const v = await saveFilter(old.name, withFilter(old.jql, chosenPeople.get()[old.id] ?? [], chosenFacets.get()[old.id] ?? [], reviewerField.get()), true);
		if (displays.get()[old.id]) saveLayout(v.id, displays.get()[old.id]);
		legacy = legacy.slice(1);
		db.set('views', legacy);
	}
}

/** Saves a filter's draft to Jira as its JQL. */
export async function saveDraft(v: View) {
	const account = me.get();
	const draft = drafts.get()[v.id];
	if (!draft || !account) return;
	const jql = asJql(draft.text);
	if (!jql) return;
	if (account.kind === 'cloud') {
		// Jira authorizes editors, including those granted access via a group or space.
		// Avoid overwriting someone else's rename or query while our draft was open.
		const fresh = await loadSharing(account, v.id);
		if (!sameSession(account) || drafts.get()[v.id] !== draft) return;
		if (fresh.name !== draft.name || oneLine(fresh.jql) !== draft.original)
			throw new Error('This query changed in Jira. Sync and review the current view before saving.');
	}
	const f = await api('PUT', `api/2/filter/${v.id.slice(2)}`, { name: draft.name, jql });
	if (!sameSession(account)) return;
	// A Jira filter editor need not own or star the view. Update both sources
	// without turning a team-only entry into a personal filter.
	const saved = f.jql ?? jql;
	const shared = teamCatalog.get()[v.id];
	if (shared) teamCatalog.set({ ...teamCatalog.get(), [v.id]: { ...shared, jql: saved } });
	if (filters.get().some((x) => x.id === v.id))
		keepFilters(filters.get().map((x) => (x.id === v.id ? { ...x, jql: saved } : x)));
	if (drafts.get()[v.id] !== draft) return;
	const { [v.id]: _, ...rest } = drafts.get();
	drafts.set(rest);
}
