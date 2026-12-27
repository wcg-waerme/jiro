import type { PlanningEntry, PlanningOptions, PlanningRow } from '#lib/shared/jira/planning-directory.ts';

export type Change = (patch: Partial<PlanningOptions>) => void;
export type Sort = NonNullable<PlanningOptions['sort']>;
export const titles = { goal: 'Goals', project: 'Projects' };
export const columns = { name: 'Name', status: 'Status', date: 'Target', issues: 'Issues' };
export const scopes = { mine: 'Owned by me', starred: 'Starred in Atlassian' };
export const reset = { scope: undefined, query: '', status: '', related: '', active: false, openIssues: false };
export const filtered = (o: PlanningOptions) => !!(o.scope || o.query || o.status || o.related || o.active || o.openIssues);

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
const active = new Set(['active', 'in progress', 'on track', 'at risk', 'off track', 'behind', 'in flight']);
export const statusLabel = (value?: string) => {
	if (!value) return 'No status';
	const text = value.replaceAll('_', ' ');
	const rest = text.slice(1);
	return text[0].toUpperCase() + (text === text.toUpperCase() ? rest.toLowerCase() : rest);
};
export function target(value: string) {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value))) return value;
	return new Date(value).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
}

type Row = PlanningEntry | PlanningRow;
export const statusOf = (row: Row) => 'issue' in row ? row.issue.status.name : row.status;
const name = (row: Row) => 'issue' in row ? row.issue.summary : row.label;
const key = (row: Row) => 'issue' in row ? row.issue.key : row.key;

export function display(rows: Row[], options: PlanningOptions) {
	const { sort, desc, status, related, openIssues, group } = options;
	const query = options.query?.trim().toLowerCase();
	const visible = rows.filter(row => {
		if (status && statusOf(row) !== status) return false;
		if ('issue' in row) {
			if (related && !row.links.some(link => link.id === related)) return false;
		} else {
			if (options.active && !active.has(statusLabel(row.status).toLowerCase())) return false;
			if (openIssues && row.total <= row.done) return false;
		}
		return !query || [name(row), key(row)].some(value => value?.toLowerCase().includes(query));
	});
	// Leave items with no target or no status last, even in descending order.
	const direction = desc ? -1 : 1;
	function compare(a?: string, b?: string) {
		return a && b ? direction * collator.compare(a, b) : Number(!!b) - Number(!!a);
	}
	visible.sort((a, b) => {
		let by = 0;
		if (sort === 'status') by = compare(statusOf(a), statusOf(b));
		if (!('issue' in a) && !('issue' in b)) {
			if (sort === 'date') by = compare(a.targetDate, b.targetDate);
			if (sort === 'issues') by = direction * (a.total - b.total);
		}
		return by || compare(name(a), name(b)) || compare(key(a), key(b));
	});
	return {
		count: visible.length,
		groups: Map.groupBy(visible, row => group ? statusOf(row) || '' : '')
	};
}
