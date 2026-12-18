import { CAT_LABEL, CATS, type BoardColumn, type Cat, type Issue, type Sprint, type Status } from '#lib/shared/jira/api.ts';

export type Column = { id: string; name: string; cat: Cat; statuses: string[]; issues: Issue[] };

/**
 * A board's columns. With Jira's column config: its columns in its order, each holding the issues of its statuses
 * (issues in no column stay off the board, as in Jira). Without: one per status among `issues`, plus `extra` (where a
 * dragged card can go), To do → In progress → Done, in the order the statuses first appear.
 */
export function columns(issues: Issue[], extra: Status[] = [], config?: BoardColumn[]): Column[] {
	if (config) {
		const known = new Map([...extra, ...issues.map((i) => i.status)].map((s) => [s.id, s.cat]));
		return config.map((c, n) => ({
			id: c.name,
			name: c.name,
			// a column's category from a status it holds, else its place: the first is To do, the last Done
			cat: c.statuses.map((s) => known.get(s)).find(Boolean) ?? (n === 0 ? 'new' : n === config.length - 1 ? 'done' : 'indeterminate'),
			statuses: c.statuses,
			issues: issues.filter((i) => c.statuses.includes(i.status.id))
		}));
	}
	const byId = new Map<string, Column>();
	for (const s of [...issues.map((i) => i.status), ...extra]) if (!byId.has(s.id)) byId.set(s.id, { id: s.id, name: s.name, cat: s.cat, statuses: [s.id], issues: [] });
	for (const i of issues) byId.get(i.status.id)!.issues.push(i);
	const all = [...byId.values()];
	return CATS.flatMap((cat) => all.filter((c) => c.cat === cat));
}

/** How a list groups its issues, and orders them within a group. */
export type Grouping = 'cat' | 'status' | 'assignee' | 'type' | 'priority' | 'sprint' | 'none';
/** A list's grouping until its Display says otherwise: by status, Done's folded (the list's own). */
export const GROUP: Grouping = 'status';
/** A view's grouping until its Display says otherwise: a Scrum board's list by sprint (its backlog), else GROUP. */
export const groupOf = (view: { board?: { type?: string } }): Grouping => (view.board?.type === 'scrum' ? 'sprint' : GROUP);
export type Ordering = 'jira' | 'updated' | 'created' | 'key' | 'priority' | 'status' | 'assignee' | 'type' | 'summary';
/** `sprint`: a sprint's group; grouped by sprint, the one without is the backlog. */
export type Group = { id: string; label: string; cat?: Cat; sprint?: Sprint; issues: Issue[] };

const num = (key: string) => Number(key.split('-').pop());
const text = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
// ponytail: Jira's default priority names, Cloud's and Server's; a scheme's own names go after them, by name
const PRIORITY = ['blocker', 'highest', 'critical', 'high', 'major', 'medium', 'minor', 'low', 'lowest', 'trivial'];
const rank = (p: string | null) => (p == null ? 99 : PRIORITY.indexOf(p.toLowerCase()) + 1 || 50);
const ORDER: Record<Exclude<Ordering, 'jira'>, (a: Issue, b: Issue) => number> = {
	updated: (a, b) => b.updated.localeCompare(a.updated),
	created: (a, b) => b.created.localeCompare(a.created),
	key: (a, b) => a.project.key.localeCompare(b.project.key) || num(b.key) - num(a.key),
	priority: (a, b) => rank(a.priority) - rank(b.priority) || text(a.priority ?? '', b.priority ?? ''),
	status: (a, b) => CATS.indexOf(a.status.cat) - CATS.indexOf(b.status.cat) || text(a.status.name, b.status.name),
	assignee: (a, b) => text(a.assignee?.name ?? '￿', b.assignee?.name ?? '￿'),
	type: (a, b) => text(a.type, b.type),
	summary: (a, b) => text(a.summary, b.summary)
};

/**
 * The issues in groups (in the order a group first appears; status categories To do → Done), each sorted by `order`.
 * Ties keep Jira's order. By sprint: `sprints` first (a board's, empty ones too), then any other an issue is in, then
 * the backlog.
 */
export function group(issues: Issue[], by: Grouping, order: Ordering = 'jira', sprints: Sprint[] = []): Group[] {
	const sorted = order === 'jira' ? issues : [...issues].sort(ORDER[order]);
	if (by === 'none') return sorted.length ? [{ id: '*', label: 'All issues', issues: sorted }] : [];
	if (by === 'sprint') {
		const byId = new Map<number, Group>();
		for (const s of [...sprints, ...sorted.flatMap((i) => i.sprint ?? [])]) if (!byId.has(s.id)) byId.set(s.id, { id: `s-${s.id}`, label: s.name, sprint: s, issues: [] });
		const backlog: Group = { id: 'backlog', label: 'Backlog', issues: [] };
		for (const i of sorted) (i.sprint ? byId.get(i.sprint.id)! : backlog).issues.push(i);
		return [...byId.values(), backlog];
	}
	if (by === 'cat') return CATS.map((cat) => ({ id: cat, label: CAT_LABEL[cat], cat, issues: sorted.filter((i) => i.status.cat === cat) })).filter((g) => g.issues.length);
	const of = (i: Issue): [string, string, Cat?] =>
		by === 'status' ? [i.status.id, i.status.name, i.status.cat] : by === 'assignee' ? [i.assignee?.id ?? '-', i.assignee?.name ?? 'Unassigned'] : by === 'type' ? [i.type, i.type || 'No type'] : [i.priority ?? '-', i.priority ?? 'No priority'];
	const byId = new Map<string, Group>();
	for (const i of sorted) {
		const [id, label, cat] = of(i);
		if (!byId.has(id)) byId.set(id, { id, label, cat, issues: [] });
		byId.get(id)!.issues.push(i);
	}
	const all = [...byId.values()];
	return by === 'status' ? CATS.flatMap((c) => all.filter((g) => g.cat === c)) : all;
}
