// What lists issues (built-in views, Jira filters, projects, boards) and keeping their lists in sync: the page
// renders from the cache at once and syncs with Jira behind it.
import { atom, computed } from 'nanostores';
import { teamViews, refreshTeamViews } from './team-views.ts';
import { observeSharing, viewScopes } from './view-sharing.ts';
import type { FilterSharing } from '#lib/shared/jira/team-view.ts';
import * as db from '#lib/shared/db/db.ts';
import { and, splitQuery, api, FIELDS, JiraError, normalize, search, stale, status, user, type Issue, type Me, type Status, type View } from '#lib/shared/jira/api.ts';
import { kept } from '#lib/shared/helpers/ui.ts';
import { fail, me, offline, recover, unreachable } from '#lib/modules/session/model/session.model.ts';
import { issues, look, open, seen, sprintField, sprintOf } from '#lib/modules/issue/model/issue.model.ts';
import { eventsOf, type Event } from '#lib/modules/issue/model/events.ts';
import { flush, send } from '#lib/modules/issue/model/queue.model.ts';
import { linked, mrFields, mrsIn, pipelineEvents } from '#lib/modules/issue/model/mr.model.ts';
import { chosenFacets, chosenPeople, displays, setDisplay, withFilter } from './display.model.ts';
import { findReleases, RELEASES, releases } from './releases.model.ts';
import { boardSprints, forgetSprints } from './sprints.model.ts';
import { sameSession } from '#lib/modules/issue/model/service-request.ts';
import { directory, type JiraBoard, type JiraSpace } from './directory.ts';
import { favoriteGroups, loadFavorites, savePin } from './favorites.model.ts';
import { inboxFolder, inboxType, type InboxItem } from './inbox.ts';
import { inboxDisplay, manualUnread, setManualUnread } from './personal-settings.model.ts';
import { INBOX_WINDOW_MS, inboxTriage, triageNow } from './inbox-triage.model.ts';
export * from './inbox.ts';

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

const projectView = (key: string, name = key, avatar?: string): View => ({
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

/** The site's Atlassian Team field (`customfield_N`), found once; null where it has none, undefined till asked. */
export const teamField = atom<string | null | undefined>(undefined);
/** The site's Start date field (Advanced Roadmaps' Target start where there's none), found with the Team field. */
export const startField = atom<string | null | undefined>(undefined);
/** The site's Reviewer field (a user, or several), found with the Team field. */
export const reviewerField = atom<string | null | undefined>(undefined);

/** What a site's field can be told to be, where its name doesn't say so. */
export type Role = 'start' | 'reviewer';
/** The fields the user named as the site's Start date and Reviewer, by site: a renamed or translated one isn't guessed. */
export const fieldChoices = kept<Record<string, Partial<Record<Role, string>>>>('siteFields', {});
const chosen = (role: Role) => fieldChoices.get()[me.get()?.site ?? '']?.[role];
const ROLE = { start: { atom: startField, key: 'startField' }, reviewer: { atom: reviewerField, key: 'reviewerField' } };
const people = (f: any) => f.schema?.type === 'user' || f.schema?.items === 'user';
/** A role's field by Jira's English name for it, among all the site's. */
const GUESS: Record<Role, (all: any[]) => string | null> = {
	start: (all) => {
		const date = all.filter((f) => f.schema?.type === 'date');
		return (date.find((f) => /^start date$/i.test(f.name)) ?? date.find((f) => f.schema?.custom?.endsWith('jpo-custom-field-baseline-start')))?.id ?? null;
	},
	reviewer: (all) => all.find((f) => /^reviewers?$/i.test(f.name) && people(f))?.id ?? null
};

/** The site's fields a role can be (dates, people), by name; `current`: the one it is now. */
export async function fieldsFor(role: Role): Promise<{ fields: Array<{ id: string; name: string }>; current?: string }> {
	const all: any[] = await api('GET', 'api/2/field');
	const fields = all.filter(role === 'start' ? (f) => f.schema?.type === 'date' : people).map((f) => ({ id: String(f.id), name: String(f.name) }));
	return { fields: fields.sort((a, b) => a.name.localeCompare(b.name)), current: chosen(role) };
}

/**
 * Names the site's field for a role (null: Jira's name decides again) and lets the cached issues go: they were fetched
 * without it, and a sync never fetches an unchanged issue again. The page reloads after.
 */
export async function chooseField(role: Role, id: string | null) {
	const site = me.get()!.site;
	const { [role]: _, ...rest } = fieldChoices.get()[site] ?? {};
	fieldChoices.set({ ...fieldChoices.get(), [site]: id ? { ...rest, [role]: id } : rest });
	const now = id ?? GUESS[role](await api('GET', 'api/2/field'));
	ROLE[role].atom.set(now);
	await db.set(ROLE[role].key, now);
	await db.clearIssues();
}

/** The Team, Start date and Reviewer fields' ids, asked of Jira the first time: a view's sync fetches them with the rest. */
async function findFields() {
	if (teamField.get() !== undefined && sprintField.get() !== undefined) return [teamField.get(), startField.get(), reviewerField.get()];
	try {
		const all: any[] = await api('GET', 'api/2/field');
		teamField.set(all.find((f) => f.schema?.type === 'team')?.id ?? null);
		// the user's choice, else by its English name (the palette's "Start date field…" names a renamed or translated one)
		startField.set(chosen('start') ?? GUESS.start(all));
		reviewerField.set(chosen('reviewer') ?? GUESS.reviewer(all));
		sprintField.set(all.find((f) => f.schema?.custom === 'com.pyxis.greenhopper.jira:gh-sprint')?.id ?? null);
		db.set('sprintField', sprintField.get());
		db.set('teamField', teamField.get());
		db.set('startField', startField.get());
		db.set('reviewerField', reviewerField.get());
	} catch (e) {
		// Jira refused (no such API): no such fields; no answer at all: asked again on the next sync
		if (e instanceof JiraError) teamField.set(null), startField.set(null), reviewerField.set(null), sprintField.set(null);
	}
	return [teamField.get(), startField.get(), reviewerField.get()];
}

/** The most issues a view syncs at first: a list this long was cut there, and grows as its end is scrolled to. */
export const CAP = 5000;
/** How many more issues each scroll to a cut list's end brings. */
const STEP = 1000;
/**
 * How far each view's list reaches in this tab: CAP, and STEP more each time its end comes into view. A reload starts
 * at CAP again. ponytail: each sync asks again from the top to the reach (a light page per 100): a cursor kept per
 * view, if lists of tens of thousands come
 */
export const extent = atom<Record<string, number>>({});
const reach = (id: string) => extent.get()[id] ?? CAP;
/** Whether the view's list stopped at its reach: Jira has more. */
export const cut = (l: Record<string, List>, ext: Record<string, number>, id: string) => (l[id]?.keys.length ?? 0) >= (ext[id] ?? CAP);

/** The next STEP issues of a cut view, once its sync now running is done; true when the list grew. */
export async function more(view: View): Promise<boolean> {
	await inflight.get(view.id)?.promise;
	const had = lists.get()[view.id]?.keys.length ?? 0;
	if (!cut(lists.get(), extent.get(), view.id)) return false;
	extent.set({ ...extent.get(), [view.id]: reach(view.id) + STEP });
	await sync(view, true);
	return (lists.get()[view.id]?.keys.length ?? 0) > had;
}

// a view synced this recently is not asked again on focus or on opening it
const FRESH = 30_000;

export const lists = atom<Record<string, List>>({});
// Before saved and starred were separate, every cached filter was starred.
type SavedFilter = View & { favourite?: boolean };
export const filters = atom<SavedFilter[]>([]);
export const availableFilters = computed([filters, teamViews], (personal, shared) => {
	const ids = new Set(personal.map((f) => f.id));
	return [...personal, ...Object.values(shared).filter((v) => !ids.has(v.id))];
});
/** The Jira boards of the projects the user's issues are in, favourites first. */
export const boards = atom<View[]>([]);
/** Boards the user hid from the sidebar, by site: not kept warm either. */
export const hiddenBoards = kept<Record<string, string[]>>('hiddenBoards', {});
const hiddenHere = () => hiddenBoards.get()[me.get()?.site ?? ''] ?? [];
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
/** Ids of the views being synced now. */
export const syncing = atom<string[]>([]);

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

/** Restored with this site's cache only for the account that ran the search. */
export const searched = atom('');
export const advancedSearch = atom(false);
export const SEARCH_LIFETIME = 4 * 60 * 60 * 1000;

// JQL reads as JQL by its operators; anything else is Jira's text search, as a prefix (the palette's way)
const JQL = /[=~<>]|\w\(|\border\s+by\b|\bis\s+(not\s+)?(?:empty|null)\b|\bin\s*\(|^\s*\(*\s*(?:\w+|cf\[\d+\]|"[^"]+"|'[^']+')\s+(?:was|changed)\b/i;

/**
 * Search's fields, Jira's basic search: values of each, any of them; all fields. A person (Assignee, Reporter,
 * Reviewer): an id, `me` or `none`. Team and Reviewer: in the site's field (none: the field is left out).
 */
export type Criteria = Partial<Record<'project' | 'issuetype' | 'status' | 'statusCategory' | 'priority' | 'assignee' | 'reporter' | 'reviewer' | 'labels' | 'team', string[]>>;
export const criteria = atom<Criteria>({});

const quote = (s: string) => `"${s.replace(/["\\]/g, '\\$&')}"`;
/** The fields whose values are people: `me` and `none` stand for currentUser() and EMPTY. */
const PERSON: string[] = ['assignee', 'reporter', 'reviewer'];
const value = (field: string, v: string) => (PERSON.includes(field) && v === 'me' ? 'currentUser()' : PERSON.includes(field) && v === 'none' ? 'EMPTY' : quote(v));

/**
 * The Search view of `q` and the fields: words are Jira's text search, as a prefix (the palette's way); JQL goes as it
 * is, the fields joined to it with AND, before its ORDER BY. Nothing typed or chosen: no JQL, nothing to sync.
 */
export function searchView(q: string, c: Criteria = {}): View {
	const t = q.trim();
	const typed = JQL.test(t);
	const { where: w, order } = splitQuery(asJql(t));
	const fields = Object.entries(c)
		.filter(([f, v]) => v?.length && jqlName(f as Field))
		.map(([f, v]) => `${jqlName(f as Field)} in (${v!.map((x) => value(f, x)).join(', ')})`);
	const where = w?.trim();
	// typed JQL in brackets: its ORs stay its own
	const jql = [where && typed && fields.length ? `(${where})` : where, ...fields].filter(Boolean).join(' AND ');
	return { id: 'search', name: 'Search', jql: jql && `${jql} ORDER BY ${order?.trim() || 'updated DESC'}` };
}

type Field = keyof Criteria;
/** A Search field's name in JQL: Team and Reviewer by the site's field's id (none where the site has no such field). */
export function jqlName(f: Field) {
	const id = f === 'team' ? teamField.get() : f === 'reviewer' ? reviewerField.get() : f;
	return id && f !== id ? `cf[${id.replace('customfield_', '')}]` : id || null;
}
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// `name in (…)`, its list may hold a quoted ")" or a call (currentUser()); or `name = value`, one value: quoted, a call
// or a word (`!=` is no choice); a person's `name is EMPTY` too, the same as `in (EMPTY)`
const literal = String.raw`(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\w+\(\)|[\w.-]+)`;
const clauseOf = (name: string, person = false) =>
	new RegExp(String.raw`${escape(name)}\s*(?:\s+in\s*\((\s*${literal}(?:\s*,\s*${literal})*\s*)\)|=\s*(${literal})${person ? '|\\s+is\\s+(EMPTY)\\b' : ''})`, 'i');
// Only edit whole, top-level conjuncts. Quoted text, nested expressions and ORs belong to the user.
function fieldClause(q: string, f: Field, name: string) {
	const { terms, order, or } = splitQuery(q);
	const person = PERSON.includes(f);
	const re = clauseOf(name, person);
	const matches = terms.map((t) => t.match(re)).filter((m, i) => {
		if (!m || m[0] !== terms[i]) return false;
		// Literal account IDs named like our shortcuts must never turn into functions or empty values.
		return !person || !/(['"])(me|none)\1/i.test(m[0]);
	});
	const match = matches.length === 1 ? matches[0] : null;
	return { terms, order, or, match };
}

/**
 * The values a Search field has in the typed JQL, as its `field in (…)` lists them: the fields' buttons read the text.
 * `status = Open`, typed by hand, reads as Open chosen; a field's next choice makes it an `in (…)`.
 * A negation (`not in`, `!=`, `is not EMPTY`) is no choice of the field's: nothing chosen, and a choice adds to it with AND.
 */
export function valuesOf(q: string, f: Field): string[] {
	const name = jqlName(f);
	const m = name && fieldClause(q, f, name).match;
	if (!m) return [];
	return [...(m[1] ?? m[2] ?? m[3]).matchAll(new RegExp(literal, 'g'))]
		.map(([v]) => {
			if (/^["']/.test(v)) return v.slice(1, -1).replace(/\\(["'\\])/g, '$1');
			if (PERSON.includes(f) && /^currentUser\(\)$/i.test(v)) return 'me';
			if (PERSON.includes(f) && /^EMPTY$/i.test(v)) return 'none';
			return v;
		});
}

/**
 * Search's text with a field's values set: its `field in (…)` replaced where it stands, added at the end with AND, or
 * taken out. Words typed become Jira's text search first; a typed OR goes in brackets, so the field narrows all of it.
 */
export function withValues(q: string, f: Field, values: string[]): string {
	const name = jqlName(f);
	if (!name) return q;
	const { terms, order, or, match } = fieldClause(asJql(q), f, name);
	const clause = values.length ? `${name} in (${values.map((v) => value(f, v)).join(', ')})` : '';
	if (match) terms.splice(terms.indexOf(match[0]), 1, clause);
	else if (clause) {
		if (or) terms[0] = `(${terms[0]})`;
		terms.push(clause);
	} else return q;
	return [terms.filter(Boolean).join(' AND '), order && `ORDER BY ${order}`].filter(Boolean).join(' ');
}

/**
 * A saved filter's text as it is being edited on its page, by view id: Search's way (words or JQL, the fields), shown at
 * once, Jira's filter left as it was until saved. ponytail: in memory, gone with a reload; kept() it if drafts should last
 */
export const drafts = atom<Record<string, string>>({});
/** JQL on one line, for a one-line field: Jira keeps a filter's line breaks, which a field would drop, gluing words. */
export const oneLine = (jql: string) => jql.replace(/\s*\n\s*/g, ' ').trim();
/** Words as Jira's text search, as Search reads them; JQL as it is. */
export function asJql(q: string) {
	const t = q.trim();
	if (/^[a-z][a-z0-9_]*-\d+$/i.test(t)) return `key = ${t.toUpperCase()}`;
	return !t || JQL.test(t) ? t : `text ~ ${quote(`${t}*`)}`;
}
// Visual filtering composes JQL behind the scenes. Only edit our own plain-text prefix
// or exact key, never a user's quoted terms or a branch of a compound expression.
export const isJql = (q: string) => JQL.test(q);
export function searchText(q: string, replacement?: string) {
	if (!isJql(q)) return replacement ?? q;
	const { terms, order, or } = splitQuery(q);
	const found = terms.map((term) => term.match(/^text ~ "((?:[^"\\]|\\.)*)\*"$/) ?? term.match(/^key = ([A-Z][A-Z0-9_]*-\d+)$/));
	const i = found.findIndex(Boolean);
	if (replacement === undefined) return found[i]?.[1].replace(/\\(["\\])/g, '$1') ?? '';
	const next = asJql(replacement);
	if (i >= 0) terms.splice(i, 1, next);
	else if (next) {
		if (or) terms[0] = '(' + terms[0] + ')';
		terms.unshift(next);
	}
	const where = terms.filter(Boolean).join(' AND ');
	return where && order ? where + ' ORDER BY ' + order : where;
}
/** The view as its page shows it: a filter with its draft's JQL. */
export const drafted = (v: View, d: Record<string, string>): View => (d[v.id] !== undefined ? { ...v, jql: asJql(d[v.id]) } : v);

/** Edits a filter's text: its list is asked again; the filter's own JQL, or nothing, puts it back. */
export function editFilter(v: View, q: string) {
	const { [v.id]: _, ...rest } = drafts.get();
	drafts.set(asJql(q) && oneLine(asJql(q)) !== oneLine(v.jql) ? { ...rest, [v.id]: q } : rest);
	invalidate(v.id);
	return sync(drafted(v, drafts.get()), true);
}

/** Saves a filter's draft to Jira as its JQL. */
export async function saveDraft(v: View) {
	const account = me.get();
	const draft = drafts.get()[v.id];
	const jql = asJql(draft ?? '');
	if (!jql) return;
	const f = await api('PUT', `api/2/filter/${v.id.slice(2)}`, { name: v.name, jql });
	if (!sameSession(account)) return;
	// A Jira filter editor need not own or star the view. Update both sources
	// without turning a team-only entry into a personal filter.
	const saved = f.jql ?? jql;
	const shared = teamViews.get()[v.id];
	if (shared) teamViews.set({ ...teamViews.get(), [v.id]: { ...shared, jql: saved } });
	if (filters.get().some((x) => x.id === v.id))
		keepFilters(filters.get().map((x) => (x.id === v.id ? { ...x, jql: saved } : x)));
	if (drafts.get()[v.id] !== draft) return;
	const { [v.id]: _, ...rest } = drafts.get();
	drafts.set(rest);
}

/** Searches again: the last search's list goes, so a refused JQL shows Jira's error, not the old results. */
export function searchFor(q = searched.get(), c = criteria.get(), advanced = isJql(q)) {
	advancedSearch.set(advanced);
	searched.set(q);
	criteria.set(c);
	invalidate('search');
	db.set('search', { q, c, advanced, at: Date.now(), user: me.get()?.user.id });
	return sync(searchView(q, c), true);
}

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
function loadSpaces(force = false) {
	const account = me.get();
	if (!account || (!force && Date.now() - spacesFetched < 3600_000)) return;
	return spaceList ??= (async () => {
		const rows = account.kind === 'cloud' ? directory<JiraSpace>('api/2/project/search', account) : await api<JiraSpace[]>('GET', 'api/2/project');
		const projects: Catalog['projects'] = [];
		for await (const p of rows) projects.push({ id: p.id, key: p.key, name: p.name, avatar: p.avatarUrls?.['32x32'], favourite: p.favourite });
		if (!sameSession(account)) return;
		catalog.set({ types: [], statuses: [], priorities: [], ...catalog.get(), projects });
		db.set('catalog', catalog.get());
		spacesFetched = Date.now();
	})().finally(() => (spaceList = undefined));
}

let cataloging: Promise<void> | undefined;

export const loadCatalog = () =>
	(cataloging ??= Promise.all([loadSpaces(), api<any[]>('GET', 'api/2/issuetype'), api<any[]>('GET', 'api/2/status'), api<any[]>('GET', 'api/2/priority')])
		.then(([, t, s, y]) => {
			catalog.set({
				projects: catalog.get()?.projects ?? [],
				// one per name: a site has a type of each name per project, with the same icon or near it
				types: [...new Map(t.map((x) => [x.name as string, { name: x.name as string, icon: x.iconUrl as string | undefined }])).values()],
				statuses: s.map(status),
				priorities: y.map((x) => ({ name: x.name as string, icon: x.iconUrl as string | undefined }))
			});
			db.set('catalog', catalog.get());
		})
		.catch((e) => {
			cataloging = undefined;
			console.warn('Search’s fields have only the values kept from before:', e);
		}));

/** Inbox's events, newest first: others' comments and changes on its issues, as far as they were fetched. */
export const inbox = computed([issues, lists, me, pipelineEvents, triageNow], (all, l, m, pipelines, now) => {
	if (!m) return [];
	const since = now - INBOX_WINDOW_MS;
	return [...listed(all, l, INBOX.id).flatMap((i) => eventsOf(i, m.user)), ...pipelines]
		.filter((e) => Date.parse(e.at) >= since)
		.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
});
/** When Inbox first ran on this site (ms): what came before is read, so it doesn't open on a hundred old lines. */
export const inboxSince = atom(0);
// A pipeline can finish after Jira's updated timestamp. Keep that read boundary separate
// from both the issue's actual update time and synced manual unread marks.
const readPipelines = atom<Record<string, number>>({});
export function markInboxUnread(e: Event) {
	setManualUnread(e.key, e);
}
export function markInboxRead(key: string) {
	setManualUnread(key);
	const issue = issues.get()[key];
	if (issue) look(issue);
	const latest = inbox.get().find((e) => e.key === key);
	const at = latest && Date.parse(latest.at);
	const readThrough = at && (!issue || at > Date.parse(issue.updated)) ? at : undefined;
	const old = readPipelines.get();
	if (old[key] === readThrough) return;
	const next = { ...old };
	if (readThrough) next[key] = readThrough;
	else delete next[key];
	readPipelines.set(next);
}
/** Called only when the issue detail is actually in view, never while warming the Inbox. */
export function lookInboxIssue(issue: Issue) {
	markInboxRead(issue.key);
}
export const fresh = (s: Record<string, string>, e: Event) => {
	return manualUnread.get()[e.key]?.startsWith(e.id + '~') ||
		Date.parse(e.at) > Math.max(inboxSince.get(), readPipelines.get()[e.key] ?? 0, s[e.key] ? Date.parse(s[e.key]) : 0);
};
export const inboxItems = computed([inbox, seen, inboxSince, manualUnread, readPipelines, inboxTriage, triageNow], (events, s, _since, _marks, _read, triage, now): InboxItem[] =>
	events.map((event) => ({ event, unread: fresh(s, event), folder: inboxFolder(event, triage[event.key], now) })));
/** Badge scope is independent of search and display filters. */
export const unreadInbox = computed([inboxItems, inboxDisplay], (items, display) => items
	.filter(({ event, folder, unread }) => unread && folder === 'Inbox' &&
		(!display.priority || !display.priorityBadge || display.include.includes(inboxType(event))))
	.map(({ event }) => event));

/**
 * A system notification of each new mention or failed pipeline while Jiro's tab is in the background, once the user
 * allowed them; `onclick`: its issue, on a click. Returns the unsubscribe.
 */
export function notifyInbox(onclick: (key: string) => void) {
	const start = Date.now();
	const told = new Set<string>();
	// Record arrivals even while hidden. Restoring, unsnoozing or changing the badge must not replay them.
	return inbox.subscribe((events) => {
		for (const e of events) {
			if ((e.kind !== 'mention' && e.kind !== 'failed') || Date.parse(e.at) < start) continue;
			const id = `${e.key}/${e.id}`;
			if (told.has(id)) continue;
			told.add(id);
			if (!fresh(seen.get(), e) || inboxFolder(e, inboxTriage.get()[e.key], triageNow.get()) !== 'Inbox') continue;
			if (!document.hidden || typeof Notification === 'undefined' || Notification.permission !== 'granted') continue;
			const n = new Notification(`${e.key} ${issues.get()[e.key]?.summary ?? ''}`, { body: e.kind === 'mention' ? `${e.who?.name ?? 'Someone'}: ${e.text}` : e.text, tag: id });
			n.onclick = () => {
				focus();
				onclick(e.key);
				n.close();
			};
		}
	});
}

/**
 * Fetches the comments and changes of Inbox's issues updated since they were last fetched, one at a time.
 * ponytail: 20 a run, two requests each; the rest on the next warm run. A changes-only endpoint if Inbox's lag matters.
 */
export async function fillInbox() {
	const behind = listed(issues.get(), lists.get(), INBOX.id).filter((i) => i.detailed !== i.updated);
	for (const i of behind.slice(0, 20)) {
		if (!me.get() || offline.get()) return;
		await open(i.key);
	}
}

/** The view with that id among `lists` (a component passes `$views`, `$projects`, `$boards`, `$releases` to follow them). */
export const viewFor = (id: string, ...lists: Array<readonly View[]>): View =>
	(lists.length ? lists : [views.get(), projects.get(), boards.get(), releases.get()]).flat().find((v) => v.id === id) ??
	(id === 'search' ? searchView(searched.get(), criteria.get()) : id === RELEASES.id ? RELEASES : id.startsWith('p-') ? projectView(id.slice(2)) : id.startsWith('f-') ? UNAVAILABLE_FILTER : BUILTIN[0]);

/** The issues of a view, in its order. */
export const listed = (all: Record<string, Issue>, l: Record<string, List>, id: string): Issue[] => (l[id]?.keys ?? []).map((k) => all[k]).filter(Boolean);

/** How the view's JQL orders by Jira's rank first, if it does: only there does an issue dragged up or down stay put. */
export const ranked = (jql: string): 'asc' | 'desc' | null => {
	const m = jql.match(/\border\s+by\s+rank\b(?:\s+(asc|desc))?\s*(?:,|$)/i);
	return m ? (m[1]?.toLowerCase() === 'desc' ? 'desc' : 'asc') : null;
};

/**
 * Puts the issue just before or after another in a view ordered by rank: shown at once, then Jira ranks it (queued
 * with no Jira); Jira's refusal puts the list back and throws.
 * ponytail: no ⌘Z (undo's steps are the issue model's, the lists are this one's): drag it back
 */
export async function rank(view: View, key: string, to: { before: string } | { after: string }, sourceId = view.id) {
	const dir = ranked(view.jql);
	const old = lists.get()[view.id];
	const other = 'before' in to ? to.before : to.after;
	if (!dir || !old || other === key) return;
	const keys = old.keys.filter((k) => k !== key);
	const n = keys.indexOf(other);
	if (n < 0) return;
	keys.splice('before' in to ? n : n + 1, 0, key);
	if (keys.join() === old.keys.join()) return;
	const keep = (l: List) => (lists.set({ ...lists.get(), [view.id]: l }), db.putList(view.id, l));
	const now = { ...old, keys };
	keep(now);
	// before on screen is a higher rank, unless the view lists the lowest first
	const above = 'before' in to === (dir === 'asc');
	try {
		await send(key, 'PUT', 'agile/1.0/issue/rank', { issues: [key], [above ? 'rankBeforeIssue' : 'rankAfterIssue']: other }, 'Reordering');
		// The filtered result can include cards outside the base board's current page.
		// Retain the base cache for offline use but reconcile with Jira on next display.
		const source = lists.get()[sourceId];
		if (sourceId !== view.id && source) {
			const dirty = { ...source, at: 0 };
			lists.set({ ...lists.get(), [sourceId]: dirty });
			db.putList(sourceId, dirty);
		}
	} catch (e) {
		// a sync since then has Jira's order already
		if (lists.get()[view.id] === now) keep(old);
		throw e;
	}
}

export const UNAVAILABLE_FILTER: View = { id: 'missing-filter', name: 'View unavailable', jql: '' };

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
	if (!filters.get().some((f) => f.id === v.id)) rememberFilter({ ...v, favourite: false });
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

async function discoverFilters() {
	const before = filters.get();
	const account = me.get();
	const cloud = account?.kind === 'cloud';
	const snapshot = viewScopes.get();
	type Filter = FilterSharing & { id: string; name: string; jql?: string; favourite?: boolean };
	let all: Filter[] | undefined;
	try {
		if (cloud) all = await api('GET', 'api/2/filter/my?includeFavourites=true&expand=jql,favourite');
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
			const f = await api<Filter>('GET', 'api/2/filter/' + id.slice(2) + '?expand=jql,favourite');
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
async function migrate() {
	while (legacy.length) {
		const old = legacy[0];
		const v = await saveFilter(old.name, withFilter(old.jql, chosenPeople.get()[old.id] ?? [], chosenFacets.get()[old.id] ?? [], reviewerField.get()), true);
		if (displays.get()[old.id]) setDisplay(v.id, displays.get()[old.id]);
		legacy = legacy.slice(1);
		db.set('views', legacy);
	}
}

const inflight = new Map<string, { promise: Promise<void>; jql: string }>();

// A later query can reuse the same view id before an earlier request finishes.
function invalidate(id: string) {
	inflight.delete(id);
	syncing.set(syncing.get().filter((x) => x !== id));
	const { [id]: _, ...rest } = lists.get();
	lists.set(rest);
	db.putList(id, { keys: [], at: 0 });
}

/**
 * Syncs a view unless it was synced in the last `fresh` ms (`force`: anyway); one sync per view at a time. `quiet`: a
 * view synced in the background, whose refusal (a board whose filter the user can't see) is no error of the page's.
 */
export function sync(view: View, force = false, fresh = FRESH, quiet = false): Promise<void> {
	// The rule set and Insights queries change independently of their stable cache slot.
	// An older in-flight response must not repopulate it after a change.
	const previous = inflight.get(view.id)?.jql ?? lists.get()[view.id]?.jql;
	if (view.id.includes('~') && previous !== undefined && previous !== view.jql) invalidate(view.id);
	const at = lists.get()[view.id]?.at ?? 0;
	// an empty Search has nothing to ask (a board's JQL comes with its configuration)
	if (!me.get() || (!view.jql && !view.board) || (!force && Date.now() - at < fresh)) return Promise.resolve();
	let p = inflight.get(view.id)?.promise;
	if (!p) {
		const current = () => inflight.get(view.id)?.promise === p;
		p = run(view, quiet, current).finally(() => {
			if (current()) inflight.delete(view.id);
		});
		inflight.set(view.id, { promise: p, jql: view.jql });
	}
	return p;
}

/**
 * Asks Jira for the view's keys and update times only, then fetches in full just the issues that changed since the
 * cache got them: a quiet sync is one small request.
 */
async function run(view: View, quiet: boolean, current: () => boolean) {
	const kind = me.get()!.kind;
	syncing.set([...syncing.get(), view.id]);
	try {
		// the user's own changes first: what the sync fetches then has them
		await flush();
		if (!me.get() || !current()) return;
		// a board's filter and columns change in Jira now and then: read again hourly
		if (view.board && (!view.jql || Date.now() - (view.board.resolved ?? 0) > 3600_000)) view = await resolveBoard(view);
		// a Scrum board's sprints to come, empty ones too: its backlog lists them
		if (view.board?.type === 'scrum') {
			try {
				await boardSprints(view.board.id);
			} catch (e) {
				if (!(e instanceof JiraError) || ![403, 404].includes(e.status)) throw e;
				forgetSprints(view.board.id);
			}
		}
		// to the view's reach (`extent`): 5000 at first, more as its end is scrolled to
		// the fields MR links were seen in: the rows show their pipelines without being opened
		const mr = mrFields(issues.get());
		const light = await search(kind, view.jql, ['updated', ...mr], reach(view.id));
		if (!current()) return;
		const [team, start, reviewer] = await findFields();
		if (!current()) return;
		const cached = issues.get();
		const keys = stale(cached, light.map((r) => ({ key: r.key, updated: r.fields.updated })));
		// Old entries do not identify service desks. An empty string means this Jira did not supply the kind.
		const changed = new Set(keys);
		for (const { key } of light) if (!changed.has(key) && cached[key]?.project.type === undefined) keys.push(key);
		// v12 cache entries have no sprint, even on an otherwise unchanged issue.
		if (view.board?.type === 'scrum' && sprintField.get()) {
			const seen = new Set(keys);
			for (const { key } of light) if (!seen.has(key) && cached[key]?.sprint === undefined) keys.push(key);
		}
		const fresh: Record<string, Issue> = {};
		const fields = [...FIELDS, ...[team, start, reviewer, sprintField.get()].filter((f): f is string => !!f)];
		for (let i = 0; i < keys.length; i += 100) {
			for (const r of await search(kind, `key in (${keys.slice(i, i + 100).join(',')})`, fields)) {
				// comments and transitions stay from the last time it was opened, until it is opened again
				const previous = issues.get()[r.key];
				const incoming = normalize(r);
				fresh[r.key] = { ...previous, parent: null, ...incoming };
				if (previous && incoming.status.id !== previous.status.id) fresh[r.key].transitions = undefined;
				sprintOf(fresh[r.key], r);
				if (team) fresh[r.key].team = r.fields[team]?.name || r.fields[team]?.title || r.fields[team]?.value || null;
				if (start) fresh[r.key].start = r.fields[start]?.slice(0, 10) || null;
				if (reviewer) fresh[r.key].reviewers = [r.fields[reviewer] ?? []].flat().flatMap((u) => user(u) ?? []);
			}
		}
		if (!current()) return;
		const list = { keys: light.map((r) => r.key), at: Date.now(), jql: view.jql };
		issues.set({ ...issues.get(), ...fresh });
		lists.set({ ...lists.get(), [view.id]: list });
		if (mr.length) linked.set({ ...linked.get(), ...Object.fromEntries(light.map((r) => [r.key, mr.flatMap((f) => mrsIn(r.fields[f]))])) });
		recover();
		if (keys.length) db.putIssues(Object.values(fresh));
		db.putList(view.id, list);
	} catch (e) {
		if (!current()) return;
		if (quiet && !unreachable(e)) console.warn(`${view.name} wasn't synced:`, e);
		else fail(e);
	} finally {
		if (current()) syncing.set(syncing.get().filter((id) => id !== view.id));
	}
}

// every board's issues are kept too, synced less often: there can be hundreds
// ponytail: a board is one small search per 10 min plus its configuration hourly; spread them out if Jira rate-limits
const BOARD_FRESH = 600_000;
let warming: Promise<void> | undefined;

/**
 * Syncs every view one after another, so switching to one shows it current; then looks for filters and boards, and
 * syncs the boards. One run at a time.
 */
export const warm = (): Promise<void> => (warming ??= warmAll().finally(() => (warming = undefined)));

async function warmAll() {
	for (const v of views.get()) if (!v.id.startsWith('f-') || favoriteIds.get().has(v.id)) await sync(drafted(v, drafts.get()));
	await fillInbox();
	await discover();
	for (const b of boards.get()) if (me.get() && !hiddenHere().includes(b.id)) await sync(b, false, BOARD_FRESH, true);
	// the releases to come, as the boards: what is in each shows at once; a released one syncs when it is opened
	await findReleases(projects.get().map((p) => p.id.slice(2)));
	for (const r of releases.get()) if (me.get() && !r.release!.released) await sync(r, false, BOARD_FRESH, true);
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
export const refreshFavorites = () => me.get()?.kind === 'cloud' ? discover(true) : undefined;
function discover(force = false) {
	if (!me.get() || (!force && Date.now() - discovered < 3600_000)) return;
	return discovering ??= rediscover(force).catch(discoveryError).finally(() => (discovering = undefined));
}

async function rediscover(force: boolean) {
	const scanSpaces = Date.now() - discovered >= 3600_000;
	if (scanSpaces) discovered = Date.now();
	// who the user is, again: a new name or avatar since signing in
	const m = me.get();
	const u = user(await api('GET', 'api/2/myself'));
	if (!sameSession(m)) return;
	if (u) {
		// A new login in another tab must not reassign the open session's drafts.
		if (m.user.id !== u.id) return me.set(null);
		me.set({ ...m, user: u });
	}
	await migrate();
	if (!sameSession(m)) return;
	const spaces = m.kind === 'cloud' ? loadSpaces(force)?.catch(discoveryError) : undefined;
	await Promise.all([discoverFilters().catch(discoveryError), loadFavorites(), refreshTeamViews()]);
	if (sameSession(m)) await discoverBoards(m, scanSpaces);
	await spaces;
}

function discoveryError(e: unknown) {
	if (unreachable(e) || (e instanceof JiraError && e.status === 401)) fail(e);
	else if (!(e instanceof JiraError && e.status === 404)) console.warn('Jira discovery failed:', e);
}

/**
 * A board's JQL and columns from its configuration: its filter's JQL, narrowed by a Kanban board's sub-query, or on a
 * Scrum board to its backlog: the issues in sprints not yet completed, and the rest not done. Its board shows the
 * active sprint's.
 */
async function resolveBoard(view: View): Promise<View> {
	const c = await api('GET', `agile/1.0/board/${view.board!.id}/configuration`);
	const f = await api('GET', `api/2/filter/${c.filter.id}`);
	let jql: string = f.jql;
	if (c.subQuery?.query) jql = and(jql, c.subQuery.query);
	if (view.board!.type === 'scrum') jql = and(jql, 'sprint in openSprints() OR statusCategory != Done');
	const columns = c.columnConfig.columns.filter((col: any) => col.statuses.length).map((col: any) => ({ name: col.name, statuses: col.statuses.map((s: any) => String(s.id)) }));
	const current = boards.get().find((b) => b.id === view.id) ?? view;
	const resolved = { ...current, jql, board: { ...current.board!, columns, resolved: Date.now() } };
	boards.set(boards.get().map((b) => (b.id === view.id ? resolved : b)));
	db.set('boards', boards.get());
	return resolved;
}
