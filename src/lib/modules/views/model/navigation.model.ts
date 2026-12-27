import { atom, computed } from 'nanostores';
import * as db from '#lib/shared/db/db.ts';
import { and, api, status, type Issue, type Status, type View } from '#lib/shared/jira/api.ts';
import { localChoice } from '#lib/modules/session/model/local-choice.ts';
import { me } from '#lib/modules/session/model/session.model.ts';
import { issues, onIssueHidden } from '#lib/modules/issue/model/issue-reads.ts';
import { sameSession } from '#lib/modules/issue/model/service-request.ts';
import { directory, type JiraSpace } from './directory.ts';
import { teamViews } from './team-views.ts';

// Planning directories have no JQL of their own and never join background sync.
export const PLANNING: View[] = [
	{ id: 'goals', name: 'Goals', jql: '' },
	{ id: 'projects', name: 'Projects', jql: '' }
];

export const DOCUMENTS: View = { id: 'documents', name: 'Documents', jql: '' };
export const OBJECTS: View = { id: 'objects', name: 'Objects', jql: '' };
export const DIRECTORIES = [...PLANNING, DOCUMENTS, OBJECTS];

export const BUILTIN: View[] = [
	{ id: 'mine', name: 'My issues', jql: 'assignee = currentUser() AND resolution = Unresolved ORDER BY updated DESC' },
	{ id: 'reported', name: 'Reported by me', jql: 'reporter = currentUser() AND resolution = Unresolved ORDER BY updated DESC' },
	{
		id: 'recent',
		name: 'Recently updated',
		jql: '(assignee = currentUser() OR reporter = currentUser() OR watcher = currentUser()) AND updated >= -14d ORDER BY updated DESC'
	}
];

/** Inbox: what others did on the issues I'm on (assignee, reporter, watcher), last two weeks. Its own list, synced warm. */
export const INBOX: View = { id: 'inbox', name: 'Inbox', jql: BUILTIN[2].jql };

export const projectView = (key: string, name = key, avatar?: string): View => ({
	id: `p-${key}`,
	name,
	avatar,
	jql: `project = "${key}" AND resolution = Unresolved ORDER BY updated DESC`
});

/** A view's result as last synced: its issues in Jira's order. */
export type List = { keys: string[]; at: number; jql?: string };

// a JQL's "open issues only", with the AND joining it to the rest: `resolution = Unresolved` or `is EMPTY`,
// `statusCategory != Done`, `status not in (…)` or `!= X` (what boards write: Done, Closed, Deployed), and a Kanban
// board's own sub-query, which hides the done issues of released versions
const OPEN = String.raw`(?:resolution\s*(?:=\s*unresolved|is\s+empty)\b|statusCategory\s*(?:!=\s*"?done"?|not\s+in\s*\([^)]*\))|status\s*(?:!=\s*(?:"[^"]*"|\w+)|not\s+in\s*\([^)]*\))|\(\s*fixVersion\s+in\s+unreleasedVersions\(\)\s+OR\s+fixVersion\s+is\s+EMPTY\s*\))`;
const UNRESOLVED = new RegExp(String.raw`\s+AND\s+${OPEN}|\b${OPEN}(?:\s+AND\s+|\s*(?=ORDER\s+BY\b|$))`, 'gi');

/** How far back Insights counts done issues a view of open ones leaves out. */
export const DONE_DAYS = 90;

/**
 * The issues a view's JQL leaves out by keeping to unresolved ones, done in the last 90 days: what Insights counts as
 * done, resolved and on time. Null for a view that keeps its done issues.
 * ponytail: the clauses in OPEN at the top level only; one inside an OR group, or a status by its id, stays, and the
 * view counts no done ones
 */
export function doneOf(view: View): View | null {
	const open = view.jql.replace(UNRESOLVED, '');
	if (!view.jql || open === view.jql) return null;
	return { id: `${view.id}~done`, name: `${view.name}, done`, jql: and(open, `statusCategory = Done AND updated >= -${DONE_DAYS}d`) };
}

/**
 * The issues of these epics, wherever they are: an epic's progress in Insights counts them all, not only those some
 * synced view has. Null for none.
 * ponytail: the first 100 epics, by `parent` (Cloud's; Server/DC's Epic Link is not asked, its sync just fails quietly)
 */
export function kidsOf(view: View, epics: string[]): View | null {
	if (!epics.length) return null;
	return { id: `${view.id}~kids`, name: `${view.name}, epics' issues`, jql: `parent in (${[...epics].sort().slice(0, 100).join(',')})` };
}

/**
 * Search's JQL for the issues behind an Insights number: the view's open ones matching `clause`, and those done in the
 * last `days` (what Insights counts), whether or not the view keeps its done ones.
 * ponytail: done "when" is the change to the Done category in JQL, the resolution date in Insights: a reopened and
 * redone issue can differ by a day or so
 */
export function insightJql(view: View, clause: string, days: number) {
	const when = me.get()?.kind === 'server' ? 'resolved' : 'statusCategoryChangedDate';
	return and(view.jql.replace(UNRESOLVED, ''), `${clause} AND (statusCategory != Done OR ${when} >= -${days}d)`);
}

export const lists = atom<Record<string, List>>({});
onIssueHidden(key => {
	const next = { ...lists.get() };
	for (const [id, list] of Object.entries(next)) {
		if (!list.keys.includes(key)) continue;
		next[id] = { ...list, keys: list.keys.filter(k => k !== key), at: 0 };
		void db.putList(id, next[id]);
	}
	lists.set(next);
});

// Before saved and starred were separate, every cached filter was starred.
export type SavedFilter = View & { favourite?: boolean };
export const filters = atom<SavedFilter[]>([]);
export const availableFilters = computed([filters, teamViews], (personal, shared) => {
	const ids = new Set(personal.map((f) => f.id));
	return [...personal, ...Object.values(shared).filter((v) => !ids.has(v.id))];
});
/** The Jira boards of the projects the user's issues are in, favourites first. */
export const boards = atom<View[]>([]);
/** Boards the user hid from the sidebar, by site: not kept warm either. */
export const hiddenBoards = localChoice<Record<string, string[]>>('hiddenBoards', {});
export const hiddenHere = () => hiddenBoards.get()[me.get()?.site ?? ''] ?? [];
/** Hides these boards on this site, and shows the rest. */
export const hideBoards = (ids: string[]) => hiddenBoards.set({ ...hiddenBoards.get(), [me.get()!.site]: ids });
// A newly created board is usable before the next background discovery.
export function rememberBoard(v: View) {
	boards.set([v, ...boards.get().filter((b) => b.id !== v.id)]);
	db.set('boards', boards.get());
}

/** Hides a board from the sidebar, or shows it again. */
export function toggleBoard(id: string) {
	const h = hiddenHere();
	hideBoards(h.includes(id) ? h.filter((x) => x !== id) : [...h, id]);
}

// All saved filters can be opened. Only favorites need a background sync.
export const views = computed(availableFilters, (f) => [...BUILTIN, INBOX, ...f]);
// the same list while the projects are: a change to an issue mustn't make every page reading them start over
let lastProjects: View[] = [];
export const projects = computed(issues, (all) => {
	const seen = new Map<string, Issue['project']>();
	for (const i of Object.values(all)) seen.set(i.project.key, i.project);
	const next = [...seen.values()].map((p) => projectView(p.key, p.name, p.avatar)).sort((a, b) => a.name.localeCompare(b.name));
	return JSON.stringify(next) === JSON.stringify(lastProjects) ? lastProjects : (lastProjects = next);
});

/**
 * What Search's fields offer: the site's projects, types, statuses and priorities, fetched once per page load and kept,
 * so they're offered offline too.
 */
export type Catalog = { projects: (Issue['project'] & { id?: string; favourite?: boolean })[]; types: Array<{ name: string; icon?: string }>; statuses: Status[]; priorities: Array<{ name: string; icon?: string }> };
export const catalog = atom<Catalog | null>(null);
// Quick find can open a space before a single one of its issues is cached. Keep the
// background board and release sync scoped to the user's active spaces (projects).
export const knownSpaces = computed([projects, catalog], (active, site) => {
	const spaces = new Map(active.map((v) => [v.id, v]));
	for (const p of site?.projects ?? []) {
		const v = projectView(p.key, p.name, p.avatar);
		const current = spaces.get(v.id);
		if (!current) spaces.set(v.id, v);
		else if (!current.avatar && v.avatar) spaces.set(v.id, { ...current, avatar: v.avatar });
	}
	return [...spaces.values()];
});

// Search and Favorites share one space list. A fresh device has no issue cache to infer these from.
let spaceList: Promise<void> | undefined;
let spacesFetched = 0;
let cataloging: Promise<void> | undefined;
me.listen((_, previous) => {
	if (!previous || sameSession(previous)) return;
	spaceList = cataloging = undefined;
	spacesFetched = 0;
	catalog.set(null);
});
export function loadSpaces(force = false) {
	const account = me.get();
	if (!account || (!force && Date.now() - spacesFetched < 3600_000)) return;
	if (spaceList) return spaceList;
	const current = (): boolean => spaceList === pending && sameSession(account);
	const pending = (async () => {
		const rows = account.kind === 'cloud' ? directory<JiraSpace>('api/2/project/search', account) : await api<JiraSpace[]>('GET', 'api/2/project');
		const projects: Catalog['projects'] = [];
		for await (const p of rows) projects.push({ id: p.id, key: p.key, name: p.name, avatar: p.avatarUrls?.['32x32'], favourite: p.favourite });
		if (!current()) return;
		catalog.set({ types: [], statuses: [], priorities: [], ...catalog.get(), projects });
		db.set('catalog', catalog.get());
		spacesFetched = Date.now();
	})().finally(() => { if (spaceList === pending) spaceList = undefined; });
	return spaceList = pending;
}

const picker = (path: string) => api<any[]>('GET', path, undefined, { catalog: true });

export function loadCatalog() {
	if (cataloging) return cataloging;
	const account = me.get();
	if (!account) return Promise.resolve();
	const pending = Promise.all([loadSpaces(), picker('api/2/issuetype'), picker('api/2/status'), picker('api/2/priority')])
		.then(([, t, s, y]) => {
			if (cataloging !== pending || !sameSession(account)) return;
			catalog.set({
				projects: catalog.get()?.projects ?? [],
				// one per name: a site has a type of each name per project, with the same icon or near it
				types: [...new Map(t.map((x) => [x.name as string, { name: x.name as string, icon: x.iconUrl as string | undefined }])).values()],
				statuses: s.map(status),
				priorities: y.map((x) => ({ name: x.name as string, icon: x.iconUrl as string | undefined }))
			});
			db.set('catalog', catalog.get());
		})
		.catch(() => {
			if (cataloging !== pending) return;
			cataloging = undefined;
			console.warn('Search fields could not be refreshed.');
		});
	return cataloging = pending;
}

/** The issues of a view, in its order. */
export const listed = (all: Record<string, Issue>, l: Record<string, List>, id: string): Issue[] => (l[id]?.keys ?? []).map((k) => all[k]).filter(Boolean);

export const UNAVAILABLE_FILTER: View = { id: 'missing-filter', name: 'View unavailable', jql: '' };
