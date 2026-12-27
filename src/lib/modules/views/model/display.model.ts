// Filter choices and Display, per view. Jira filters persist the query. A layout only changes how matches are shown.
import { MediaQuery } from 'svelte/reactivity';
import { atom, computed, type WritableAtom } from 'nanostores';
import { and, type Cat, type Issue, type Status } from '#lib/shared/jira/api.ts';
import { UNASSIGNED } from '#lib/shared/helpers/people.ts';
import { localChoice } from '#lib/modules/session/model/local-choice.ts';
import * as db from '#lib/shared/db/db.ts';
import { displayChecks, durableStatuses, restrictedDefaults, validDefaults, type Display, type ViewDefaults } from '#lib/shared/jira/view-defaults.ts';
import { me } from '#lib/modules/session/model/session.model.ts';
import { currentCloud } from './cloud-preference.ts';
import { listOf, mergeSelection, options } from './personal-setting.ts';
import { viewScopes } from './view-sharing.ts';
import { canShareDefaults, sharedFilters, teamCatalog, teamError, publishDefaults } from './team-views.ts';
import type { Access } from './view-sharing.ts';

export { PROPS, type Display, type Mode } from '#lib/shared/jira/view-defaults.ts';

/** The ones a timeline's row has room for, beside its title. */
export const TIMELINE_PROPS: readonly string[] = ['priority', 'key', 'type', 'status', 'assignee'];

/** Whose issues each view shows (account ids, or UNASSIGNED); a view with none here shows its default. Empty: everyone. */
const localPeople = localChoice<Record<string, string[]>>('people', {}, true);
/** The rest of Filter, per view: `s:<status>`, `c:<status category>`, `t:<type>`, `l:<label>`, `m:<team>`, `y:<priority>`, `j:<project key>`, `r:<reporter's id>`, `v:<reviewer's id>`. */
const localFacets = localChoice<Record<string, string[]>>('facets', {}, true);
// Only Server/DC writes browser layouts. Never seed Cloud settings from an unknown previous user.
const legacyGroups = new Set(['cat', 'status', 'assignee', 'type', 'priority', 'sprint', 'none']);
const legacyOrders = new Set(['jira', 'updated', 'created', 'key', 'priority', 'status', 'assignee', 'type', 'summary']);
const remembered = localChoice<Record<string, Display>>('display', {});
const layouts = atom<Record<string, Display>>({});
type Preferences = ViewDefaults & { people?: string[] };
type Change = { patch: Preferences; revision: string | null };

export const personalLayouts = atom<Record<string, Preferences>>({});
export const displayDrafts = atom<Record<string, Change>>({});
me.listen((_, previous) => {
	if (!currentCloud(previous)) {
		displayDrafts.set({});
		layouts.set({});
	}
});

function merge(current: Preferences, patch: Preferences) {
	const next = { ...current, ...patch };
	if (patch.order && !('direction' in patch)) delete next.direction;
	return next;
}

// Personal overrides win one field at a time. A temporary change only shadows its own
// fields until this visit ends. Keep the people and facets out of Display and Save as view.
const effective = computed([teamCatalog, personalLayouts, displayDrafts], (team, personal, drafts) => {
	const all: Record<string, Preferences> = {};
	for (const [view, row] of Object.entries(team)) if (row.defaults) all[view] = row.defaults;
	for (const [view, settings] of Object.entries(personal)) all[view] = merge(all[view] ?? {}, settings);
	for (const [view, change] of Object.entries(drafts)) all[view] = merge(all[view] ?? {}, change.patch);
	return all;
});

export const displays = computed([remembered, layouts, me, effective], (previous, current, account, cloud) => {
	const merged = { ...previous };
	if (account?.kind === 'cloud') {
		for (const [view, { people, facets, ...display }] of Object.entries(cloud)) merged[view] = display;
	} else {
		for (const [view, layout] of Object.entries(current)) merged[view] = { ...previous[view], ...layout };
	}
	return merged;
});

const savedFilter = /^f-\d+$/;
const quickFilters = /^(?:mine|reported|recent|[br]-\d+|p-[a-zA-Z]\w*)$/;

function choices(local: typeof localPeople, key: 'people' | 'facets') {
	return computed([local, effective, me], (saved, cloud, account) => {
		if (account?.kind !== 'cloud') return saved;
		// Filter IDs repeat across sites. Read only this account's choices, even before
		// Jira identifies the audience or when a previously shared filter becomes private.
		const result = { ...saved };
		for (const id of Object.keys(saved)) if (savedFilter.test(id)) delete result[id];
		for (const [view, layout] of Object.entries(cloud)) {
			if (savedFilter.test(view)) result[view] = layout[key] ?? [];
			else if (account.oauth && quickFilters.test(view)) {
				if (layout[key]) result[view] = layout[key];
				else if (layout.people || layout.facets) delete result[view];
			}
		}
		return result;
	});
}
export const chosenPeople = choices(localPeople, 'people');
export const chosenFacets = choices(localFacets, 'facets');

// Each view has its own preference. Adding more views never rewrites another layout or
// exhausts a shared list. Only a view ID can appear in the key, never its JQL or title.
const displayId = (view: string) => view === 'search' || savedFilter.test(view) || quickFilters.test(view);
const settings = new Map<string, ReturnType<typeof options<Preferences>>>();
function displaySetting(view: string) {
	const known = settings.get(view);
	if (known) return known;
	const setting = options<Preferences>('view.' + view, {
		...displayChecks,
		people: listOf((id) => typeof id === 'string' && id.length > 0 && id.length <= 255),
		facets: listOf((id) => typeof id === 'string' && /^[sctlmyjrv]:.+$/u.test(id))
	});
	setting.value.listen((layout) => {
		const next = { ...personalLayouts.get() };
		if (Object.keys(layout).length) next[view] = layout;
		else delete next[view];
		personalLayouts.set(next);
		if (me.get()?.oauth && quickFilters.test(view) && (layout.people || layout.facets)) rememberStatuses(view, layout);
	});
	settings.set(view, setting);
	return setting;
}
export function loadDisplay(view: string) {
	if (me.get()?.kind === 'cloud' && displayId(view)) return displaySetting(view).sync();
}

const save = <T>(store: WritableAtom<Record<string, T>>, view: string, value: T) => store.set({ ...store.get(), [view]: value });

function temporary(view: string, patch: Preferences) {
	if (me.get()?.kind !== 'cloud' || !savedFilter.test(view)) return false;
	const current = displayDrafts.get()[view];
	// A cached or deep-linked filter can arrive before Jira reports its audience.
	if (!current && viewScopes.get()[view] === 'Private' && !sharedFilters.get().has(view)) return false;
	save(displayDrafts, view, {
		patch: merge(current?.patch ?? {}, patch),
		revision: current ? current.revision : teamCatalog.get()[view]?.revision ?? null
	});
	return true;
}

export function discardDisplay(view: string) {
	if (!displayDrafts.get()[view]) return;
	const { [view]: _, ...rest } = displayDrafts.get();
	displayDrafts.set(rest);
}

export function saveForMe(view: string) {
	const change = displayDrafts.get()[view];
	if (!change || me.get()?.kind !== 'cloud') return;
	displaySetting(view).edit((current) => merge(current, change.patch));
	discardDisplay(view);
}

export function followTeam(view: string) {
	if (!currentCloud(me.get()) || !sharedFilters.get().has(view) || !personalLayouts.get()[view] || displayDrafts.get()[view]) return;
	displaySetting(view).edit(() => ({}));
}

/** Only explicitly edited fields go to the team. Never copy a personal layout into shared storage. */
export function sharedChanges(change: Change) {
	const { people, ...patch } = change.patch;
	return !people?.length && validDefaults(patch) ? patch : undefined;
}

/** Check the complete result before requesting access. A layout-only publication never
 * changes even one shared filter, including when a draft clears some of them. */
export function publication(change: Change, defaults: ViewDefaults = {}, minimized = !db.canCache()) {
	const full = sharedChanges(change);
	const { people, facets, ...layout } = change.patch;
	const allowed = (patch: ViewDefaults) => canShareDefaults(merge(defaults, patch), minimized);
	return {
		all: full && allowed(full) ? full : undefined,
		layout: (facets || people?.length) && validDefaults(layout) && allowed(layout) ? layout : undefined,
		named: !!full && minimized && restrictedDefaults(full)
	};
}

/** Reapplying edits to a newer revision requires an explicit review. Never publish here. */
export function reviewLatest(view: string, change: Change) {
	const revision = teamCatalog.get()[view]?.revision ?? null;
	if (!teamError.get() && revision !== change.revision && displayDrafts.get()[view] === change)
		save(displayDrafts, view, { ...change, revision });
}

export async function saveForEveryone(view: string, change: Change, access: Access, part: 'all' | 'layout' = 'all') {
	const team = teamCatalog.get()[view];
	if (displayDrafts.get()[view] !== change || change.revision !== (team?.revision ?? null))
		throw new Error('This view changed. Review the latest settings before saving again.');
	const patch = publication(change, team?.defaults)[part];
	if (!patch) throw new Error('These settings cannot be shared. Save them for yourself instead.');
	const revision = await publishDefaults(view, change.revision, merge(team?.defaults ?? {}, patch), access);
	if (displayDrafts.get()[view] !== change) return;
	if (part === 'layout' && revision) {
		const { people, facets } = change.patch;
		save(displayDrafts, view, { revision, patch: { ...(people && { people }), ...(facets && { facets }) } });
	} else discardDisplay(view);
}

export function restoreStatusChoices(value: unknown) {
	if (me.get()?.oauth && value && typeof value === 'object')
		localFacets.set(durableStatuses(value as Record<string, string[]>, {}));
}

// Keep the cold-start copy in step with edits on any device. Never restore only the
// status part of a remote filter that also narrows results by people or names.
function rememberStatuses(view: string, layout: Preferences) {
	const safe = durableStatuses({ [view]: layout.facets ?? [] }, { [view]: layout.people ?? [] })[view];
	const previous = localFacets.get();
	if (JSON.stringify(previous[view]) === JSON.stringify(safe)) return;
	const next = { ...previous };
	if (safe) next[view] = safe;
	else delete next[view];
	localFacets.set(next);
	void db.set('statusChoices', durableStatuses(next, localPeople.get()));
}

function setChoice(view: string, key: 'people' | 'facets', values: string[]) {
	const account = me.get();
	if (account?.kind !== 'cloud' || !(savedFilter.test(view) || (account.oauth && quickFilters.test(view)))) {
		save(key === 'people' ? localPeople : localFacets, view, values);
		return;
	}
	const patch = { [key]: values };
	if (temporary(view, patch)) return;
	// Capture the safe cold-start filter before an optimistic people edit clears the
	// local copy. Explicit choices from a newer device, even empty ones, take priority.
	const restored = key === 'people' && account.oauth && quickFilters.test(view)
		? durableStatuses({ [view]: localFacets.get()[view] ?? [] }, localPeople.get())[view] : undefined;
	displaySetting(view).edit((current) => restored && !current.facets && !current.people
		? { ...current, facets: restored, people: values }
		: merge(current, patch));
}
export const choose = (view: string, ids: string[]) => setChoice(view, 'people', ids);
export const setFacets = (view: string, facets: string[]) => setChoice(view, 'facets', facets);

export function setDisplay(view: string, d: Display, beforeShow?: string[]) {
	if (!temporary(view, d)) saveLayout(view, d, beforeShow);
}

export function saveLayout(view: string, d: Display, beforeShow?: string[]) {
	if (me.get()?.kind === 'cloud') {
		if (!displayId(view)) return;
		displaySetting(view).edit((current) => {
			const next = { ...current, ...d };
			if (d.show && beforeShow) next.show = mergeSelection(beforeShow, d.show, current.show);
			if (d.order && !('direction' in d)) delete next.direction;
			return next;
		});
		return;
	}
	const { mode, show, mrs, ...layout } = d;
	const temporary = { ...layouts.get()[view], ...layout };
	const preferences: Display = {};
	if (mode !== undefined) preferences.mode = mode;
	if (show !== undefined) preferences.show = show;
	if (mrs !== undefined) preferences.mrs = mrs;
	if (d.group && legacyGroups.has(d.group)) {
		preferences.group = d.group;
		delete temporary.group;
	}
	if (d.order && legacyOrders.has(d.order)) {
		preferences.order = d.order;
		delete temporary.order;
	}
	if (d.order && !('direction' in d)) delete temporary.direction;
	if (Object.keys(preferences).length) save(remembered, view, { ...remembered.get()[view], ...preferences });
	if (Object.keys(layout).length) save(layouts, view, temporary);
}

// a phone's width, followed: a page reading shownProps in a $derived changes with it
const narrow = new MediaQuery('(max-width: 767px)');

// A built-in view can omit the person its query fixes. Explicit property choices always win.
export const shownProps = (d: Display, view: string): string[] => {
	const phone = narrow.current;
	const implicit = view === 'mine' ? 'assignee' : view === 'reported' ? 'reporter' : undefined;
	const props = d.show ?? (phone && (!d.mode || d.mode === 'list')
		? ['priority', 'status', 'assignee']
		: ['priority', 'key', 'labels', 'status', 'assignee', 'updated']).filter((p) => p !== implicit);
	return (d.mrs ?? !phone) ? [...props, 'mrs'] : props;
};

// Jira's three status categories are shared across spaces, even when their workflows use different status names.
export const CATEGORY: Record<Cat, string> = { new: 'To Do', indeterminate: 'In Progress', done: 'Done' };

/** A shared name can describe different statuses in two spaces. Keep Jira's ID for those choices. */
export function statusChoices(statuses: Status[]) {
	// Older catalogs may only have a name. Let a cached issue with an ID fill that gap.
	const known = new Set(statuses.filter((s) => s.id).map((s) => s.name));
	const byId = new Map(statuses.filter((s) => s.id || !known.has(s.name)).map((s) => [s.id || s.name, s]));
	const counts = new Map<string, number>();
	for (const { name } of byId.values()) counts.set(name.toLowerCase(), (counts.get(name.toLowerCase()) ?? 0) + 1);
	return [...byId.values()].map(({ name, id, cat }) => {
		const ambiguous = id && counts.get(name.toLowerCase())! > 1;
		return { statusId: id || name, id: ambiguous ? id : name, label: ambiguous ? `${name} · ${CATEGORY[cat]} (#${id})` : name, cat };
	});
}

// Prefer an ID when names cannot be shared. Keep an existing selection addressable
// even if the installation policy or the available statuses have changed.
export function statusFacet(status: { id: string; statusId: string }, selected: string[], minimized = !db.canCache()) {
	const byName = 's:' + status.id;
	const byId = 's:' + status.statusId;
	if (selected.includes(byName)) return byName;
	return minimized || selected.includes(byId) ? byId : byName;
}

const KINDS = ['s:', 'c:', 't:', 'l:', 'm:', 'y:', 'j:', 'r:', 'v:'];
const facetsOf = (i: Issue) => [
	`s:${i.status.name}`,
	`s:${i.status.id}`,
	`c:${CATEGORY[i.status.cat]}`,
	`t:${i.type}`,
	`j:${i.project.key}`,
	...i.labels.map((l) => `l:${l}`),
	...(i.team ? [`m:${i.team}`] : []),
	...(i.priority ? [`y:${i.priority}`] : []),
	...(i.reporter ? [`r:${i.reporter.id}`] : []),
	...(i.reviewers ?? []).map((u) => `v:${u.id}`)
];

/** Whether the issue passes the facets: any of a kind, all kinds. */
export function matches(facets: string[], i: Issue) {
	const has = new Set(facetsOf(i));
	return KINDS.every((k) => !facets.some((f) => f.startsWith(k)) || facets.some((f) => f.startsWith(k) && has.has(f)));
}

const quote = (s: string) => `"${s.replace(/["\\]/g, '\\$&')}"`;

/**
 * `jql` narrowed by Filter's people and facets, so a Jira filter saved from it lists what the view shows here.
 * `reviewer`: the site's Reviewer field (`customfield_N`), for the reviewers chosen.
 * ponytail: not its teams: a facet has a team's name, the JQL wants its id; map them by `choices` if saved filters need it.
 */
export function withFilter(jql: string, people: string[], facets: string[], reviewer?: string | null) {
	const any = (field: string, values: string[]) => values.length && `${field} in (${values.map(quote).join(', ')})`;
	const ids = people.filter((p) => p !== UNASSIGNED);
	const who = [any('assignee', ids), people.includes(UNASSIGNED) && 'assignee is EMPTY'].filter(Boolean);
	const of = (k: string) => facets.filter((f) => f.startsWith(k)).map((f) => f.slice(2));
	const parts = [who.length > 1 ? `(${who.join(' OR ')})` : who[0], any('status', of('s:')), any('statusCategory', of('c:')), any('issuetype', of('t:')), any('labels', of('l:')), any('priority', of('y:')), any('project', of('j:')), any('reporter', of('r:')), reviewer && any(`cf[${reviewer.replace('customfield_', '')}]`, of('v:'))].filter(Boolean);
	if (!parts.length) return jql;
	const extra = parts.join(' AND ');
	return jql ? and(jql, extra) : extra;
}
