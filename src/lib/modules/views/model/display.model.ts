// Filter choices and Display, per view. Jira filters persist the query. A layout only changes how matches are shown.
import { MediaQuery } from 'svelte/reactivity';
import { atom, computed, type WritableAtom } from 'nanostores';
import { and, type Issue } from '#lib/shared/jira/api.ts';
import { UNASSIGNED } from '#lib/shared/helpers/people.ts';
import { kept } from '#lib/shared/helpers/ui.ts';
import type { Grouping, Layout } from '#lib/modules/issue/model/grouping.ts';

/** `mrs`: the issue's merge requests and their pipelines; on by default but on a phone, apart from `show` so a saved choice keeps it. */
export type Mode = 'list' | 'board' | 'insights' | 'timeline';
export type Display = Layout & { mode?: Mode; group?: Grouping; show?: string[]; mrs?: boolean };
/** The properties a row or card can show. */
export const PROPS = ['priority', 'key', 'type', 'labels', 'status', 'assignee', 'updated'] as const;

/** The ones a timeline's row has room for, beside its title. */
export const TIMELINE_PROPS: readonly string[] = ['priority', 'key', 'type', 'assignee'];

/** Whose issues each view shows (account ids, or UNASSIGNED); a view with none here shows its default. Empty: everyone. */
export const chosenPeople = kept<Record<string, string[]>>('people', {});
/** The rest of Filter, per view: `s:<status>`, `t:<type>`, `l:<label>`, `m:<team>`, `y:<priority>`, `j:<project key>`, `r:<reporter's id>`, `v:<reviewer's id>`. */
export const chosenFacets = kept<Record<string, string[]>>('facets', {});
// Keep the original display preferences compatible with other tabs and older releases. New controls only arrange
// the current session's matches. A saved Jira filter contains the query alone.
const legacyGroups = new Set(['cat', 'status', 'assignee', 'type', 'priority', 'sprint', 'none']);
const legacyOrders = new Set(['jira', 'updated', 'created', 'key', 'priority', 'status', 'assignee', 'type', 'summary']);
const remembered = kept<Record<string, Display>>('display', {});
const layouts = atom<Record<string, Display>>({});
export const displays = computed([remembered, layouts], (previous, current) => {
	const merged = { ...previous };
	for (const [view, layout] of Object.entries(current)) merged[view] = { ...previous[view], ...layout };
	return merged;
});
/** The list/board choice from when it lived on its own. */
export const oldModes = kept<Record<string, 'list' | 'board'>>('modes', {}).get();

const save = <T>(store: WritableAtom<Record<string, T>>, view: string, value: T) => store.set({ ...store.get(), [view]: value });

export const choose = (view: string, ids: string[]) => save(chosenPeople, view, ids);
export const setFacets = (view: string, facets: string[]) => save(chosenFacets, view, facets);
export function setDisplay(view: string, d: Display) {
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

// Narrow rows put the key above the title. Explicit Display choices still win.
export const shownProps = (d: Display): string[] => {
	const phone = narrow.current;
	const props = d.show ?? PROPS.filter((p) => p !== 'type' && p !== 'status');
	return (d.mrs ?? !phone) ? [...props, 'mrs'] : props;
};

const KINDS = ['s:', 't:', 'l:', 'm:', 'y:', 'j:', 'r:', 'v:'];
const facetsOf = (i: Issue) => [
	`s:${i.status.name}`,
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
	const parts = [who.length > 1 ? `(${who.join(' OR ')})` : who[0], any('status', of('s:')), any('issuetype', of('t:')), any('labels', of('l:')), any('priority', of('y:')), any('project', of('j:')), any('reporter', of('r:')), reviewer && any(`cf[${reviewer.replace('customfield_', '')}]`, of('v:'))].filter(Boolean);
	return parts.length ? and(jql, parts.join(' AND ')) : jql;
}
