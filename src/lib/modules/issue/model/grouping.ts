import { CAT_LABEL, CATS, type BoardColumn, type Cat, type Issue, type Ref, type Sprint, type Status } from '#lib/shared/jira/api.ts';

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
export type Layout = { order?: Ordering; direction?: Direction; subgroup?: Grouping; boardSubgroup?: Grouping; hierarchy?: boolean; outside?: boolean };

export type HeadingIcon =
	| { kind: 'status'; cat: Cat }
	| { kind: 'assignee' | 'reporter'; user: Issue['assignee'] }
	| { kind: 'project'; project: Issue['project'] }
	| { kind: 'team'; name: string | null }
	| { kind: 'type' | 'priority' | 'parent'; url?: string }
	| { kind: 'sprint' | 'backlog' | 'resolved' | 'unresolved' };
export type Subgroup = { label: string; count: number; icon?: HeadingIcon };

// Only `issues` participate in counts, navigation and mutations. A context row may be just a Jira reference.
export type ContextRow = { key: string; context: Ref; parent?: Ref | null };
type Row = Issue | ContextRow;
type Rows = {
	issues: Issue[];
	tree?: Row[];
	heads?: Map<string, Subgroup>;
	depth?: Map<string, number>;
	parents?: Set<string>;
};
export const rowsOf = (group: Rows): Row[] => group.tree ?? group.issues;
export type Column = Rows & { id: string; name: string; cat: Cat; statuses: string[] };
/** `sprint`: a sprint's group. Its issues must remain together even when broken down further for display. */
export type Group = Rows & { id: string; label: string; icon?: HeadingIcon; cat?: Cat; sprint?: Sprint; readOnly?: boolean };

// Use a matching issue with an icon when available. The first displayed row may be an outside parent.
function iconFor(by: Grouping | undefined, { issues, cat, sprint }: Group): HeadingIcon | undefined {
	if (cat) return { kind: 'status', cat };
	switch (by) {
		case 'assignee':
		case 'reporter': return { kind: by, user: issues.find((i) => i[by]?.avatar)?.[by] ?? issues[0][by] };
		case 'type': return { kind: by, url: issues.find((i) => i.typeIcon)?.typeIcon };
		case 'priority': return { kind: by, url: issues.find((i) => i.priorityIcon)?.priorityIcon };
		case 'project': return { kind: by, project: (issues.find((i) => i.project.avatar) ?? issues[0]).project };
		case 'team': return { kind: by, name: issues[0].team ?? null };
		case 'parent': return { kind: by, url: issues.find((i) => i.parent?.typeIcon)?.parent?.typeIcon };
		case 'sprint': return { kind: sprint ? 'sprint' : 'backlog' };
		case 'resolution': return { kind: issues[0].resolution ? 'resolved' : 'unresolved' };
	}
}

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

/** Index the site's loaded relationships once, even when there are many groups. */
export function contextOf(cache: Record<string, Issue>, matches: Issue[]) {
	const selected = new Set(matches.map((i) => i.key));
	const children = new Map<string, Ref[]>();
	function link(parent: string, child: Ref) {
		if (selected.has(child.key)) return;
		if (!children.has(parent)) children.set(parent, []);
		children.get(parent)!.push(child);
	}
	for (const i of Object.values(cache)) {
		if (i.parent) link(i.parent.key, i);
		// Prefer a child's own parent (including an explicit null) to an older subtask list.
		for (const child of i.subtasks ?? []) if (cache[child.key]?.parent === undefined) link(i.key, cache[child.key] ?? child);
	}
	return { cache, selected, children };
}
export type HierarchyContext = ReturnType<typeof contextOf>;

/** Include ancestors and descendants of matches, never siblings via an outside parent or matches in other buckets. */
function relatives(issues: Issue[], { cache, selected, children }: HierarchyContext, subgroup: number) {
	const nodes = new Map<string, Row>();
	// The same outside parent can head two different subgroups.
	const id = (key: string) => `context:${subgroup}:${key}`;
	for (const issue of issues) {
		nodes.set(issue.key, issue);
		let ref = issue.parent;
		while (ref && !selected.has(ref.key) && !nodes.has(ref.key)) {
			const loaded = cache[ref.key];
			nodes.set(ref.key, { key: id(ref.key), context: loaded ?? ref, parent: loaded?.parent });
			ref = loaded?.parent;
		}
	}
	const pending: Ref[] = [...issues];
	const visited = new Set<string>();
	for (const parent of pending) {
		if (visited.has(parent.key)) continue;
		visited.add(parent.key);
		for (const child of children.get(parent.key) ?? []) {
			if (!nodes.has(child.key)) nodes.set(child.key, { key: id(child.key), context: child, parent });
			pending.push(child);
		}
	}
	return nodes;
}

/** Break one edge per cycle, then walk iteratively even for a very deep hierarchy. */
function nest(issues: Issue[], depth: Map<string, number>, subgroup: number, context?: HierarchyContext): Row[] {
	const nodes = context ? relatives(issues, context, subgroup) : new Map(issues.map((i) => [i.key, i]));
	const parent = new Map<string, string>();
	for (const [key, i] of nodes) if (i.parent && nodes.has(i.parent.key)) parent.set(key, i.parent.key);
	const visited = new Set<string>();
	for (const key of nodes.keys()) {
		if (visited.has(key)) continue;
		const path = new Set<string>();
		let at: string | undefined = key;
		while (at && !visited.has(at)) {
			visited.add(at);
			path.add(at);
			at = parent.get(at);
		}
		if (at && path.has(at)) parent.delete(at);
	}

	const children = new Map<string | undefined, string[]>();
	for (const key of nodes.keys()) {
		const p = parent.get(key);
		if (!children.has(p)) children.set(p, []);
		children.get(p)!.push(key);
	}
	const stack = (children.get(undefined) ?? []).reverse();
	const rows: Row[] = [];
	while (stack.length) {
		const key = stack.pop()!;
		const i = nodes.get(key)!;
		const p = parent.get(key);
		depth.set(i.key, p ? depth.get(nodes.get(p)!.key)! + 1 : 0);
		rows.push(i);
		const kids = children.get(key);
		if (kids) for (let n = kids.length - 1; n >= 0; n--) stack.push(kids[n]);
	}
	return rows;
}

function arrange(rows: Rows, subgroup: Grouping | undefined, layout: Layout, context?: HierarchyContext, collapsed?: ReadonlySet<string>) {
	if (layout.hierarchy) rows.depth = new Map();
	if (subgroup && subgroup !== 'none') rows.heads = new Map();
	if (!rows.depth && !rows.heads) return;
	const outside = layout.hierarchy && layout.outside ? context : undefined;
	const sections = buckets(rows.issues, subgroup ?? 'none', []);
	let ordered = sections.flatMap((g, index) => {
		if (!g.issues.length) return [];
		const items = rows.depth ? nest(g.issues, rows.depth, index, outside) : g.issues;
		rows.heads?.set(items[0].key, { label: g.label, count: g.issues.length, icon: iconFor(subgroup, g) });
		return items;
	});
	// All descendants are contiguous, and each new subgroup starts at depth zero.
	if (rows.depth && collapsed) {
		const depth = rows.depth;
		const parents = rows.parents = new Set<string>();
		let hiddenBelow = Infinity;
		ordered = ordered.filter((issue, index) => {
			const level = depth.get(issue.key) ?? 0;
			if (level > hiddenBelow) return false;
			hiddenBelow = Infinity;
			if (!('context' in issue) && index + 1 < ordered.length && (depth.get(ordered[index + 1].key) ?? 0) > level) {
				parents.add(issue.key);
				if (collapsed.has(issue.key)) hiddenBelow = level;
			}
			return true;
		});
	}
	if (outside) rows.tree = ordered;
	rows.issues = ordered.filter((i): i is Issue => !('context' in i));
}

/**
 * Keep Jira's configured columns in order (including empty ones). Statuses outside the board stay off it. Without a
 * config, one column per status in the issues or a dragged card's targets, ordered by status category.
 */
export function columns(issues: Issue[], extra: Status[] = [], config?: BoardColumn[], layout: Layout = {}, context?: HierarchyContext): Column[] {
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
		arrange(c, layout.boardSubgroup, layout, context);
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
export function group(issues: Issue[], by: Grouping, order: Ordering = 'jira', sprints: Sprint[] = [], layout: Layout = {}, collapsed?: ReadonlySet<string>, context?: HierarchyContext): Group[] {
	const all = buckets(issues, by, sprints);
	for (const g of all) {
		g.icon = iconFor(by, g);
		g.issues = sorted(g.issues, order, layout.direction);
		arrange(g, by !== 'none' && by !== layout.subgroup ? layout.subgroup : undefined, layout, context, collapsed);
	}
	return all;
}
