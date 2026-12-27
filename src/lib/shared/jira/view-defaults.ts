import { oneOf, flag, listOf as distinct, validOptions } from './setting-checks.ts';

// The same closed set of layout options drives the controls, personal preferences and team storage.
export const GROUPS = {
	status: 'Status', cat: 'Status category', assignee: 'Assignee', reporter: 'Reporter', type: 'Type', priority: 'Priority',
	sprint: 'Sprint', project: 'Space', team: 'Team', parent: 'Parent', resolution: 'Resolution', none: 'No grouping'
};
export type Grouping = keyof typeof GROUPS;
export const ORDERS = {
	jira: 'As Jira orders', updated: 'Last updated', created: 'Created', start: 'Start date', due: 'Due date', resolved: 'Resolved',
	key: 'Key', priority: 'Priority', status: 'Status', assignee: 'Assignee', reporter: 'Reporter', type: 'Type', summary: 'Title',
	project: 'Space', team: 'Team', parent: 'Parent', sprint: 'Sprint', resolution: 'Resolution'
};
export type Ordering = keyof typeof ORDERS;
export type Direction = 'asc' | 'desc';
export type Layout = { order?: Ordering; direction?: Direction; subgroup?: Grouping; boardSubgroup?: Grouping; hierarchy?: boolean; outside?: boolean };
export type Mode = 'list' | 'board' | 'insights' | 'timeline';
export type Display = Layout & { mode?: Mode; group?: Grouping; show?: string[]; mrs?: boolean };
export const PROPS = ['priority', 'key', 'type', 'labels', 'status', 'assignee', 'reporter', 'due', 'created', 'updated'] as const;
export type ViewDefaults = Display & { facets?: string[] };

const group = oneOf(Object.keys(GROUPS));
export const displayChecks = {
	mode: oneOf(['list', 'board', 'insights', 'timeline']), group, subgroup: group, boardSubgroup: group,
	order: oneOf(Object.keys(ORDERS)), direction: oneOf(['asc', 'desc']), hierarchy: flag, outside: flag,
	show: distinct(oneOf(PROPS)), mrs: flag
};

// Jira account IDs (assignee, reporter or reviewer), free-form queries and local state stay private.
const sharedChecks = {
	...displayChecks,
	facets: distinct((value) => typeof value === 'string' && /^[sctlmyj]:[^\p{Cc}]{1,255}$/u.test(value))
};

export function validDefaults(data: unknown): data is ViewDefaults {
	return validOptions<ViewDefaults>(data, sharedChecks) && !!Object.keys(data).length && JSON.stringify(data).length <= 4096;
}

// The API and offline preflight must agree, including for hidden sidebar entries.
export function restrictedDefaults(defaults: ViewDefaults) {
	return !!defaults.facets?.some(value => !/^(s:[0-9]{1,20}|c:(To Do|In Progress|Done))$/.test(value));
}

// Only restore complete quick filters for built-in views. Dropping just the people
// or a named criterion would silently change the meaning of the saved selection.
export function durableStatuses(facets: Record<string, string[]>, people: Record<string, string[]>) {
	return Object.fromEntries(Object.entries(facets).filter(([id, values]) =>
		['mine', 'reported', 'recent', 'inbox'].includes(id) && !people[id]?.length &&
		Array.isArray(values) && values.length && validDefaults({ facets: values }) &&
		!restrictedDefaults({ facets: values })));
}
