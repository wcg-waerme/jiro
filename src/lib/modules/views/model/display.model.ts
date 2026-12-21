// Filter choices and Display, per view. Jira filters persist the query. A layout only changes how matches are shown.
import { MediaQuery } from 'svelte/reactivity';
import { atom, computed, type WritableAtom } from 'nanostores';
import { and, type Cat, type Issue, type Status } from '#lib/shared/jira/api.ts';
import { UNASSIGNED } from '#lib/shared/helpers/people.ts';
import { kept } from '#lib/shared/helpers/ui.ts';
import { GROUPS, ORDERS, type Grouping, type Layout } from '#lib/modules/issue/model/grouping.ts';
import { me } from '#lib/modules/session/model/session.model.ts';
import { flag, listOf, mergeSelection, oneOf, options } from './personal-setting.ts';

/** `mrs`: the issue's merge requests and their pipelines; on by default but on a phone, apart from `show` so a saved choice keeps it. */
export type Mode = 'list' | 'board' | 'insights' | 'timeline';
export type Display = Layout & { mode?: Mode; group?: Grouping; show?: string[]; mrs?: boolean };
/** The properties a row or card can show. */
export const PROPS = ['priority', 'key', 'type', 'labels', 'status', 'assignee', 'reporter', 'due', 'created', 'updated'] as const;

/** The ones a timeline's row has room for, beside its title. */
export const TIMELINE_PROPS: readonly string[] = ['priority', 'key', 'type', 'status', 'assignee'];

/** Whose issues each view shows (account ids, or UNASSIGNED); a view with none here shows its default. Empty: everyone. */
export const chosenPeople = kept<Record<string, string[]>>('people', {});
/** The rest of Filter, per view: `s:<status>`, `c:<status category>`, `t:<type>`, `l:<label>`, `m:<team>`, `y:<priority>`, `j:<project key>`, `r:<reporter's id>`, `v:<reviewer's id>`. */
export const chosenFacets = kept<Record<string, string[]>>('facets', {});
// The old browser preferences are defaults until the view has a Cloud layout. Only Server/DC
// continues to write the legacy format. A saved Jira filter still contains the query alone.
const legacyGroups = new Set(['cat', 'status', 'assignee', 'type', 'priority', 'sprint', 'none']);
const legacyOrders = new Set(['jira', 'updated', 'created', 'key', 'priority', 'status', 'assignee', 'type', 'summary']);
const remembered = kept<Record<string, Display>>('display', {});
const layouts = atom<Record<string, Display>>({});
const cloudLayouts = atom<Record<string, Display>>({});
export const displays = computed([remembered, layouts, me, cloudLayouts], (previous, current, account, cloud) => {
	if (account?.kind === 'cloud') return { ...previous, ...cloud };
	const merged = { ...previous };
	for (const [view, layout] of Object.entries(current)) merged[view] = { ...previous[view], ...layout };
	return merged;
});
/** The list/board choice from when it lived on its own. */
export const oldModes = kept<Record<string, 'list' | 'board'>>('modes', {}).get();

// Each view has its own preference. Adding more views never rewrites another layout or
// exhausts a shared list. Only a view ID can appear in the key, never its JQL or title.
const displayId = /^(?:mine|reported|recent|search|[fbr]-\d+|p-[a-zA-Z]\w*)$/;
const group = oneOf(Object.keys(GROUPS));
const settings = new Map<string, ReturnType<typeof options<Display>>>();
function displaySetting(view: string) {
	const known = settings.get(view);
	if (known) return known;
	const setting = options<Display>('view.' + view, {
		mode: oneOf(['list', 'board', 'insights', 'timeline']), group, subgroup: group, boardSubgroup: group,
		order: oneOf(Object.keys(ORDERS)), direction: oneOf(['asc', 'desc']), hierarchy: flag, outside: flag,
		show: listOf(oneOf(PROPS)), mrs: flag
	});
	setting.value.listen((layout) => {
		const next = { ...cloudLayouts.get() };
		if (Object.keys(layout).length) next[view] = layout;
		else delete next[view];
		cloudLayouts.set(next);
	});
	settings.set(view, setting);
	return setting;
}
export function loadDisplay(view: string) {
	if (me.get()?.kind === 'cloud' && displayId.test(view)) return displaySetting(view).sync();
}

const save = <T>(store: WritableAtom<Record<string, T>>, view: string, value: T) => store.set({ ...store.get(), [view]: value });

export const choose = (view: string, ids: string[]) => save(chosenPeople, view, ids);
export const setFacets = (view: string, facets: string[]) => save(chosenFacets, view, facets);
export function setDisplay(view: string, d: Display, beforeShow?: string[]) {
	if (me.get()?.kind === 'cloud') {
		if (!displayId.test(view)) return;
		const previous: Display = { ...(oldModes[view] && { mode: oldModes[view] }), ...remembered.get()[view] };
		displaySetting(view).edit((current) => {
			const next = { ...(Object.keys(current).length ? current : previous), ...d };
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
