// The public view model coordinates navigation and background discovery. Search, Jira filter
// management and per-list sync each own their state. The cache and pages use the same exports.
import { computed } from 'nanostores';
import * as db from '#lib/shared/db/db.ts';
import { api, JiraError, user, type Me, type View } from '#lib/shared/jira/api.ts';
import { currentProfile } from '#lib/modules/session/model/resume.model.ts';
import { fail, me, unreachable } from '#lib/modules/session/model/session.model.ts';
import { sameSession } from '#lib/modules/issue/model/service-request.ts';
import { findReleases, RELEASES, releases } from './releases.model.ts';
import { directory, type JiraBoard } from './directory.ts';
import { loadFavorites } from './favorites.model.ts';
import { refreshTeamViews } from './team-views.ts';
import { boards, BUILTIN, hiddenHere, loadSpaces, DIRECTORIES, projectView, projects, UNAVAILABLE_FILTER, views } from './navigation.model.ts';
import { criteria, drafted, drafts, searched, searchView } from './search.model.ts';
import { fillInbox } from './inbox.model.ts';
import { sync } from './view-sync.model.ts';
import { discoverFilters, favoriteIds, migrate } from './view-management.model.ts';

export * from './inbox.ts';
export * from './inbox.model.ts';
export * from './navigation.model.ts';
export * from './fields.model.ts';
export * from './search.model.ts';
export * from './view-sync.model.ts';
export * from './view-management.model.ts';

/** The view with that id among `lists` (a component passes `$views`, `$projects`, `$boards`, `$releases` to follow them). */
export const viewFor = (id: string, ...lists: Array<readonly View[]>): View =>
	(lists.length ? lists : [views.get(), projects.get(), boards.get(), releases.get()]).flat().find((v) => v.id === id) ??
	(me.get()?.kind === 'cloud' ? DIRECTORIES.find(v => v.id === id) : undefined) ??
	(id === 'search' ? searchView(searched.get(), criteria.get()) : id === RELEASES.id ? RELEASES : id.startsWith('p-') ? projectView(id.slice(2)) : id.startsWith('f-') ? UNAVAILABLE_FILTER : BUILTIN[0]);

// every board's issues are kept too, synced less often: there can be hundreds
// ponytail: a board is one small search per 10 min plus its configuration hourly; spread them out if Jira rate-limits
const BOARD_FRESH = 600_000;
let warming: Promise<void> | undefined;

/**
 * Syncs every view one after another, so switching to one shows it current; then looks for filters and boards, and
 * syncs the boards. One run at a time.
 */
export function warm(): Promise<void> {
	if (warming) return warming;
	const pending = warmAll().finally(() => { if (warming === pending) warming = undefined; });
	return warming = pending;
}

const warmTargets = computed([views, favoriteIds, drafts], (all, pins, edits) =>
	all.filter(v => !v.id.startsWith('f-') || pins.has(v.id)).map(v => drafted(v, edits)));

// Opening an initial view already leads into warm(). Include any other
// scheduled consumers of that same query in the first network request.
export function syncInitial(view: View, force = false) {
	const targets = warmTargets.get();
	const planned = targets.some(v => v.id === view.id && v.jql === view.jql);
	return sync(view, force, undefined, false, planned ? targets : []);
}

async function warmAll() {
	const account = me.get();
	// The user may edit or unpin a later view while an earlier one is loading.
	for (const { id } of warmTargets.get()) {
		if (!sameSession(account)) return;
		const targets = warmTargets.get();
		const live = targets.find(v => v.id === id);
		if (live) await sync(live, false, undefined, false, targets);
	}
	if (!sameSession(account)) return;
	await Promise.all([discover(), fillInbox()]);
	for (const b of boards.get()) {
		if (!sameSession(account)) return;
		if (!hiddenHere().includes(b.id)) await sync(b, false, BOARD_FRESH, true);
	}
	if (!sameSession(account)) return;
	// The releases to come, as the boards: what is in each shows at once.
	await findReleases(projects.get().map((p) => p.id.slice(2)));
	for (const r of releases.get()) {
		if (!sameSession(account)) return;
		if (!r.release!.released) await sync(r, false, BOARD_FRESH, true);
	}
}

let discovered = 0;

// Keep board sync scoped to active spaces, previously opened boards and favorites.
// A star or a personal pin can be outside the first page or even outside those spaces.
async function discoverBoards(account: Me, scanSpaces: boolean) {
	const known = new Set(boards.get().map((b) => b.id));
	const found = new Map<string, JiraBoard>();
	const pins = favoriteIds.get();
	function add(b: JiraBoard) {
		const id = 'b-' + b.id;
		const previous = found.get(id);
		found.set(id, { ...previous, ...b, favourite: b.favourite ?? previous?.favourite });
	}

	const keys = projects.get().slice(0, 10).map((p) => p.id.slice(2));
	// Jira's projectKeyOrId includes cross-space boards that a location check would miss.
	// Keep these per-space queries hourly even if the user requests a manual favorites sync.
	const scopes = keys.length || account.kind === 'cloud' ? keys : [null];
	for (const key of scanSpaces ? scopes : []) {
		if (!sameSession(account)) return;
		const query = key ? `projectKeyOrId=${encodeURIComponent(key)}&` : '';
		try {
			const r = await api('GET', `agile/1.0/board?${query}maxResults=50`);
			for (const b of r.values) add(b);
		} catch (e) {
			if (!key || account.kind !== 'cloud' || !(e instanceof JiraError && [403, 404].includes(e.status))) throw e;
		}
	}

	if (account.kind === 'cloud') {
		try {
			// A site with no active spaces can still have boards and planned sprints.
			let initial = keys.length ? 0 : 50;
			for await (const b of directory<JiraBoard>('agile/1.0/board', account)) {
				const id = 'b-' + b.id;
				if (initial > 0 || b.favourite === true || pins.has(id) || found.has(id) || known.has(id)) add(b);
				initial--;
			}
		} catch (e) {
			// A site can deny the directory while still listing boards by space.
			if (!(e instanceof JiraError && [403, 404].includes(e.status))) throw e;
		}
	}
	// Pins can be absent from the directory even if the board is accessible by id.
	for (const id of new Set([...known, ...pins])) {
		if (!sameSession(account)) return;
		if (!id.startsWith('b-') || found.has(id)) continue;
		try {
			const live = await api<JiraBoard>('GET', 'agile/1.0/board/' + id.slice(2));
			if ('b-' + live.id === id) add(live);
		} catch (e) {
			if (!(e instanceof JiraError && [403, 404].includes(e.status))) throw e;
		}
	}
	if (!sameSession(account)) return;
	// Directory results own names and stars. Keep configurations and new boards that arrived while polling.
	const current = new Map(boards.get().map((b) => [b.id, b]));
	for (const id of known) if (!found.has(id)) current.delete(id);
	for (const [id, b] of found) {
		const old = current.get(id);
		current.set(id, {
			id, name: b.name, jql: old?.jql ?? '', avatar: b.location?.avatarURI ?? old?.avatar,
			board: { ...old?.board, id: b.id, type: b.type, favourite: b.favourite ?? old?.board?.favourite }
		});
	}
	boards.set([...current.values()].sort((a, b) => Number(!!b.board!.favourite) - Number(!!a.board!.favourite) || a.name.localeCompare(b.name)));
	db.set('boards', boards.get());
}

// An explicit Sync also picks up changes made on another device. Focus and background sync stay cheap.
let discovering: Promise<void> | undefined;
me.listen((_, previous) => {
	if (!previous || sameSession(previous)) return;
	warming = discovering = undefined;
	discovered = 0;
});
export const refreshFavorites = () => me.get()?.kind === 'cloud' ? discover(true) : undefined;
function discover(force = false) {
	if (!me.get() || (!force && Date.now() - discovered < 3600_000)) return;
	if (discovering) return discovering;
	const account = me.get();
	const pending = rediscover(force).catch(e => {
		if (sameSession(account)) discoveryError(e);
	}).finally(() => { if (discovering === pending) discovering = undefined; });
	return discovering = pending;
}

async function rediscover(force: boolean) {
	const scanSpaces = Date.now() - discovered >= 3600_000;
	if (scanSpaces) discovered = Date.now();
	// who the user is, again: a new name or avatar since signing in
	const m = me.get();
	const u = (m && !force && currentProfile(m)) || user(await api('GET', 'api/2/myself'));
	if (!sameSession(m)) return;
	if (u) {
		// A new login in another tab must not reassign the open session's drafts.
		if (m.user.id !== u.id) return me.set(null);
		me.set({ ...m, user: u });
	}
	await migrate();
	if (!sameSession(m)) return;
	const report = (e: unknown) => { if (sameSession(m)) discoveryError(e); };
	const spaces = m.kind === 'cloud' ? loadSpaces(force)?.catch(report) : undefined;
	await Promise.all([discoverFilters().catch(report), loadFavorites(), refreshTeamViews()]);
	if (sameSession(m)) await discoverBoards(m, scanSpaces);
	await spaces;
}

function discoveryError(e: unknown) {
	if (unreachable(e) || (e instanceof JiraError && e.status === 401)) fail(e);
	else if (!(e instanceof JiraError && e.status === 404)) console.warn('Jira discovery failed.');
}
