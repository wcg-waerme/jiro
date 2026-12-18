import { CAT_LABEL, CATS, type BoardColumn, type Cat, type Issue, type Sprint, type Status } from '#lib/shared/jira/api.ts';

export const GROUPS = {
	status: 'Status', cat: 'Status category', assignee: 'Assignee', reporter: 'Reporter', type: 'Type', priority: 'Priority',
	sprint: 'Sprint', project: 'Space', team: 'Team', parent: 'Parent', resolution: 'Resolution', none: 'No grouping'
};
export type Grouping = keyof typeof GROUPS;
/** A view's grouping until its Display says otherwise: a Scrum board's list by sprint (its backlog), else by status. */
export const GROUP: Grouping = 'status';
export const groupOf = (view: { board?: { type?: string } }): Grouping => (view.board?.type === 'scrum' ? 'sprint' : GROUP);
export const ORDERS = {
	jira: 'As Jira orders', updated: 'Last updated', created: 'Created', start: 'Start date', due: 'Due date', resolved: 'Resolved',
	key: 'Key', priority: 'Priority', status: 'Status', assignee: 'Assignee', reporter: 'Reporter', type: 'Type', summary: 'Title',
	project: 'Space', team: 'Team', parent: 'Parent', sprint: 'Sprint', resolution: 'Resolution'
};
export type Ordering = keyof typeof ORDERS;
export type Direction = 'asc' | 'desc';
export type Layout = { order?: Ordering; direction?: Direction; subgroup?: Grouping; boardSubgroup?: Grouping; hierarchy?: boolean };

/** Heads are keyed by the first issue so a partially rendered group, the keyboard and bulk selection all use one order. */
type Rows = { issues: Issue[]; heads?: Map<string, { label: string; count: number }>; depth?: Map<string, number> };
export type Column = Rows & { id: string; name: string; cat: Cat; statuses: string[] };
/** `sprint`: a sprint's group. Its issues must remain together even when broken down further for display. */
export type Group = Rows & { parents?: Set<string>; id: string; label: string; cat?: Cat; sprint?: Sprint; readOnly?: boolean };

const text = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
// ponytail: Jira's default priority names, Cloud's and Server's. A scheme's own names follow, by name.
const PRIORITY = ['blocker', 'highest', 'critical', 'high', 'major', 'medium', 'minor', 'low', 'lowest', 'trivial'];
const value: Record<Exclude<Ordering, 'jira'>, (i: Issue) => string | number | undefined | null> = {
	updated: (i) => Date.parse(i.updated),
	created: (i) => Date.parse(i.created),
	resolved: (i) => i.resolved && Date.parse(i.resolved),
	start: (i) => i.start,
	due: (i) => i.due,
	key: (i) => i.key,
	priority: (i) => i.priority && `${PRIORITY.indexOf(i.priority.toLowerCase()) + 1 || 50} ${i.priority}`,
	status: (i) => `${CATS.indexOf(i.status.cat)} ${i.status.name}`,
	assignee: (i) => i.assignee?.name,
	reporter: (i) => i.reporter?.name,
	type: (i) => i.type,
	summary: (i) => i.summary,
	project: (i) => i.project.name,
	team: (i) => i.team,
	parent: (i) => i.parent?.key,
	sprint: (i) => i.sprint?.name,
	resolution: (i) => i.resolution
};

export const defaultDirection = (order: Ordering): Direction => ['updated', 'created', 'resolved', 'key'].includes(order) ? 'desc' : 'asc';

/** Only the rows within a bucket change direction. Keep ties in Jira order, missing values last either way. */
function sorted(issues: Issue[], order: Ordering, direction = defaultDirection(order)) {
	if (order === 'jira') return issues;
	const get = value[order];
	const sign = direction === 'asc' ? 1 : -1;
	return issues.map((issue) => ({ issue, v: get(issue) })).sort(({ v: a }, { v: b }) => {
		if (a == null || b == null) return Number(a == null) - Number(b == null);
		return sign * (typeof a === 'number' && typeof b === 'number' ? a - b : text.compare(String(a), String(b)));
	}).map(({ issue }) => issue);
}

/**
 * Use the parent relation, independent of issue type. An absent parent makes its child a root, never a request to add
 * an issue outside the query. Break one edge per cycle, then walk iteratively even for a very deep hierarchy.
 */
function nest(issues: Issue[], depth: Map<string, number>): Issue[] {
	const keys = new Set(issues.map((i) => i.key));
	const parent = new Map<string, string>();
	for (const i of issues) if (i.parent && keys.has(i.parent.key)) parent.set(i.key, i.parent.key);
	const visited = new Set<string>();
	for (const i of issues) {
		if (visited.has(i.key)) continue;
		const path = new Set<string>();
		let at: string | undefined = i.key;
		while (at && !visited.has(at)) {
			visited.add(at);
			path.add(at);
			at = parent.get(at);
		}
		if (at && path.has(at)) parent.delete(at);
	}

	const children = new Map<string | undefined, Issue[]>();
	for (const i of issues) {
		const p = parent.get(i.key);
		if (!children.has(p)) children.set(p, []);
		children.get(p)!.push(i);
	}
	const stack = (children.get(undefined) ?? []).reverse();
	const rows: Issue[] = [];
	while (stack.length) {
		const i = stack.pop()!;
		const p = parent.get(i.key);
		depth.set(i.key, p ? depth.get(p)! + 1 : 0);
		rows.push(i);
		const kids = children.get(i.key);
		if (kids) for (let n = kids.length - 1; n >= 0; n--) stack.push(kids[n]);
	}
	return rows;
}

function arrange(rows: Rows, subgroup?: Grouping, hierarchy?: boolean) {
	if (hierarchy) rows.depth = new Map();
	if (subgroup && subgroup !== 'none') {
		const heads = rows.heads = new Map<string, { label: string; count: number }>();
		rows.issues = buckets(rows.issues, subgroup, []).flatMap((g) => {
			if (!g.issues.length) return [];
			const issues = rows.depth ? nest(g.issues, rows.depth) : g.issues;
			heads.set(issues[0].key, { label: g.label, count: issues.length });
			return issues;
		});
	} else if (rows.depth) rows.issues = nest(rows.issues, rows.depth);
}

/**
 * Keep Jira's configured columns in order (including empty ones). Statuses outside the board stay off it. Without a
 * config, one column per status in the issues or a dragged card's targets, ordered by status category.
 */
export function columns(issues: Issue[], extra: Status[] = [], config?: BoardColumn[], layout: Layout = {}): Column[] {
	const cols: Column[] = [];
	const byStatus = new Map<string, Column>();
	const statuses = [...issues.map((i) => i.status), ...extra];
	if (config) {
		const known = new Map(statuses.map((s) => [s.id, s.cat]));
		for (const [n, c] of config.entries()) {
			// Names need not be unique. A repeated status belongs only to its first column.
			const mapped = c.statuses.filter((s) => !byStatus.has(s));
			const col: Column = {
				id: `column-${n}`,
				name: c.name,
				cat: mapped.map((s) => known.get(s)).find(Boolean) ?? (n === 0 ? 'new' : n === config.length - 1 ? 'done' : 'indeterminate'),
				statuses: mapped,
				issues: []
			};
			cols.push(col);
			for (const id of col.statuses) byStatus.set(id, col);
		}
	} else {
		for (const s of statuses) if (!byStatus.has(s.id)) byStatus.set(s.id, { id: s.id, name: s.name, cat: s.cat, statuses: [s.id], issues: [] });
		for (const cat of CATS) for (const col of byStatus.values()) if (col.cat === cat) cols.push(col);
	}
	for (const i of issues) byStatus.get(i.status.id)?.issues.push(i);
	for (const c of cols) {
		c.issues = sorted(c.issues, layout.order ?? 'jira', layout.direction);
		arrange(c, layout.boardSubgroup, layout.hierarchy);
	}
	return cols;
}

/** Never send manual rank changes when the order shown is reconstructed from other fields. */
export const canRank = (l: Layout) => (!l.order || l.order === 'jira') && (!l.boardSubgroup || l.boardSubgroup === 'none') && !l.hierarchy;

/** Group order follows Jira. Keep every sprint, including empty ones, then the backlog. */
function buckets(issues: Issue[], by: Grouping, sprints: Sprint[]): Group[] {
	if (by === 'none') return issues.length ? [{ id: '*', label: 'All issues', issues }] : [];
	if (by === 'sprint') {
		const byId = new Map<number, Group>();
		for (const s of [...sprints, ...issues.flatMap((i) => i.sprint ?? [])]) if (!byId.has(s.id)) byId.set(s.id, { id: `s-${s.id}`, label: s.name, sprint: s, issues: [] });
		const backlog: Group = { id: 'backlog', label: 'Backlog', issues: [] };
		for (const i of issues) (i.sprint ? byId.get(i.sprint.id)! : backlog).issues.push(i);
		return [...byId.values(), backlog];
	}
	if (by === 'cat') return CATS.map((cat) => ({ id: cat, label: CAT_LABEL[cat], cat, issues: issues.filter((i) => i.status.cat === cat) })).filter((g) => g.issues.length);
	const of = (i: Issue): [string, string, Cat?] => {
		switch (by) {
			case 'status': return [i.status.id, i.status.name, i.status.cat];
			case 'assignee': return [i.assignee?.id ?? '-', i.assignee?.name ?? 'Unassigned'];
			case 'type': return [i.type, i.type || 'No type'];
			case 'priority': return [i.priority ?? '-', i.priority ?? 'No priority'];
			case 'project': return [i.project.key, i.project.name || i.project.key];
			case 'team': return [i.team ?? '-', i.team ?? 'No team'];
			case 'reporter': return [i.reporter?.id ?? '-', i.reporter?.name ?? 'No reporter'];
			case 'parent': return [i.parent?.key ?? '-', i.parent ? `${i.parent.key} ${i.parent.summary}`.trim() : 'No parent'];
			case 'resolution': return [i.resolution ?? '-', i.resolution ?? 'Unresolved'];
		}
	};
	const byId = new Map<string, Group>();
	const readOnly = ['project', 'team', 'reporter', 'parent', 'resolution'].includes(by);
	for (const i of issues) {
		const [id, label, cat] = of(i);
		if (!byId.has(id)) byId.set(id, { id, label, cat, issues: [], readOnly });
		byId.get(id)!.issues.push(i);
	}
	const all = [...byId.values()];
	return by === 'status' ? CATS.flatMap((c) => all.filter((g) => g.cat === c)) : all;
}

/** Each issue stays in its own group and subgroup. Siblings keep the selected order. */
export function group(issues: Issue[], by: Grouping, order: Ordering = 'jira', sprints: Sprint[] = [], layout: Layout = {}, collapsed?: ReadonlySet<string>): Group[] {
	const all = buckets(issues, by, sprints);
	for (const g of all) {
		g.issues = sorted(g.issues, order, layout.direction);
		arrange(g, by !== 'none' && by !== layout.subgroup ? layout.subgroup : undefined, layout.hierarchy);
		// A parent's descendants are contiguous after nesting. A depth of zero also starts
		// each new subgroup, so collapsing a branch never hides unrelated matches.
		if (g.depth && collapsed) {
			const depth = g.depth;
			const parents = g.parents = new Set<string>();
			let hiddenBelow = Infinity;
			g.issues = g.issues.filter((issue, index, rows) => {
				const level = depth.get(issue.key) ?? 0;
				if (level > hiddenBelow) return false;
				hiddenBelow = Infinity;
				if (index + 1 < rows.length && (depth.get(rows[index + 1].key) ?? 0) > level) {
					parents.add(issue.key);
					if (collapsed.has(issue.key)) hiddenBelow = level;
				}
				return true;
			});
		}
	}
	return all;
}
