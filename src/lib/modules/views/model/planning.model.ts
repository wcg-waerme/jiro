import { atom } from 'nanostores';
import { issues, readGuard } from '#lib/modules/issue/model/issue-reads.ts';
import { jiraPages } from '#lib/modules/issue/model/planning-jira.ts';
import { sameSession } from '#lib/modules/issue/model/service-request.ts';
import { revalidate } from '#lib/modules/session/model/resume.model.ts';
import { fail, me } from '#lib/modules/session/model/session.model.ts';
import { JiraError } from '#lib/shared/jira/api.ts';
import { planningKey, planningResource } from '#lib/shared/jira/planning.ts';
import type {
	ActivityPage, GraphPage, PlanningEntry, PlanningFeed, PlanningItem, PlanningKind, PlanningOptions, PlanningRow, PlanningState, Section
} from '#lib/shared/jira/planning-directory.ts';

export type Source = 'jira' | 'graph' | 'children' | Section;
export type Depth = Partial<Record<Source, number>>;
export const visiblePlanning = atom<PlanningItem[]>([]);

export const emptyPlanning = (kind: PlanningKind, detail: boolean): PlanningState => ({
	kind, detail, items: [], rows: [], related: [], children: [],
	jira: {}, graph: {}, childrenFeed: {}, native: false
});

// Counts describe only unique issues on the pages this user has actually read.
// A matching pair of custom fields is never evidence of a direct relationship.
export function planningEntries(kind: PlanningKind, rows: PlanningRow[], records: PlanningItem[], direct = false) {
	const entries = new Map<string, PlanningEntry>();
	for (const { issue, links } of rows) {
		for (const link of links) {
			if (link.kind !== kind) continue;
			// A directory row aggregates every matching field. Only a link
			// opened directly from an issue is scoped to an individual field.
			const entry = entries.get(link.id) ?? { ...link, field: undefined, done: 0, total: 0 };
			const placeholder = link.id.split('/').at(-1)?.slice(0, 8);
			if (entry.label === placeholder || (entry.label === entry.key && link.label !== placeholder))
				entry.label = link.label;
			entry.key ??= link.key;
			entry.total++;
			if (issue.status.cat === 'done') entry.done++;
			entries.set(link.id, entry);
		}
	}
	for (const item of records) {
		if (item.kind !== kind) continue;
		const existing = entries.get(item.id);
		entries.set(item.id, {
			done: 0, total: 0, ...existing, ...item, direct,
			key: item.key ?? existing?.key
		});
	}
	return [...entries.values()];
}

type Feed = PlanningFeed & { next?: string; seen: Set<string> };
const feed = (): Feed => ({ seen: new Set() });

// One reader per open screen. Keep independent cursors for the three product
// queries. A Graph failure cannot hide visible Jira work or invent a zero count.
export function planningReader(kind: PlanningKind, target: PlanningItem | undefined, depth: Depth,
	publish: (value: PlanningState) => void, scope?: PlanningOptions['scope'], fromGoal?: string) {
	const owner = me.get();
	const guard = readGuard();
	const jira = jiraPages(kind, target);
	const controller = new AbortController();
	const current = () => !controller.signal.aborted && guard() && sameSession(owner);
	const rows = new Map<string, PlanningRow>();
	const records = new Map<string, PlanningItem>();
	const children = new Map<string, PlanningItem>();
	const feeds = { jira: feed(), graph: feed(), children: feed(), updates: feed(), risks: feed() };
	const notes: Record<Section, ActivityPage['notes']> = { updates: [], risks: [] };
	let selected: PlanningItem | undefined;
	let parent: PlanningItem | undefined;
	let native = false;
	let connect = false;

	function emit() {
		if (!current()) return;
		const detail = !!target;
		const work = [...rows.values()];
		const graph = [...records.values()];
		const items = planningEntries(kind, work, detail ? selected ? [selected] : [] : graph);
		const other = kind === 'goal' ? 'project' : 'goal';
		publish({
			kind, detail, native, connect, rows: work, items: scope ? items.filter(i => records.has(i.id)) : items,
			selected: target && items.find(i => i.id === target.id), parent,
			related: detail ? planningEntries(other, work, graph, true) : [],
			children: [...children.values()], jira: { ...feeds.jira }, graph: { ...feeds.graph },
			childrenFeed: { ...feeds.children },
			activity: selected && {
				updates: { notes: notes.updates, feed: { ...feeds.updates } },
				risks: { notes: notes.risks, feed: { ...feeds.risks } }
			}
		});
	}

	async function read<T = GraphPage>(input: object): Promise<T> {
		const res = await fetch('/api/planning', {
			method: 'POST', cache: 'no-store', signal: controller.signal,
			headers: { 'Content-Type': 'application/json', 'X-Jiro-Session': owner!.sessionId! },
			body: JSON.stringify(input)
		});
		if (!res.ok) throw res.status;
		return res.json();
	}

	// Navigation context is only a hint. Prove the incoming edge again using
	// the selected item's fresh key, then compare the full resource IDs.
	async function verifySource(item: PlanningItem) {
		if (!fromGoal || fromGoal === item.id || planningResource.exec(fromGoal)?.[2] !== 'goal' || !planningKey(item.key)) return;
		try {
			const edge = await read({ kind, relatedGoal: fromGoal, memberKey: item.key });
			if (!current() || edge.source?.id !== fromGoal || !edge.items.some(i => i.id === item.id)) return;
			if (kind === 'goal') parent = edge.source;
			else records.set(fromGoal, edge.source);
			emit();
		} catch (error) {
			rejectedSession(error);
			// A denied source must not take away the selected item's own data.
		}
	}

	async function page(source: Source, cursor?: string) {
		if (source === 'jira') {
			const data = await jira(cursor);
			if (!current()) return;
			feeds.jira.missing = data.missing;
			for (const row of data.rows) rows.set(row.issue.key, row);
			return data.next;
		}
		if (source === 'updates' || source === 'risks') {
			if (!selected || (source === 'risks' && kind !== 'project')) return;
			const data = await read<ActivityPage>({ kind, id: selected.id, section: source, cursor });
			if (!current()) return;
			notes[source] = [...notes[source], ...data.notes];
			if (source === 'updates') notes.updates.sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
			return data.next;
		}
		if (target && !selected) {
			const data = await read({ kind, id: target.id });
			if (!current()) return;
			selected = data.items.find(item => item.id === target.id);
			if (!selected) throw new Error('Unavailable');
			native = true;
			void verifySource(selected);
			void load('updates');
			if (kind === 'project') {
				if (depth.risks) void load('risks');
				return;
			}
			void load('children');
		}
		const data = await read(target ?
			{ kind: source === 'children' ? 'goal' : 'project', relatedGoal: target.id, cursor } :
			{ kind, cursor, scope });
		if (!current()) return;
		native = true;
		for (const item of data.items) (source === 'children' ? children : records).set(item.id, item);
		return data.next;
	}

	async function load(source: Source) {
		const f = feeds[source];
		if (!current() || f.loading) return;
		f.loading = true;
		emit();
		try {
			// Only replay user-opened pages on Back, with a bound on automatic reads.
			const limit = f.next ? 1 : Math.min(depth[source] || 1, 10);
			for (let n = 0; n < limit; n++) {
				const next = await page(source, f.next);
				if (!current()) return;
				if (next && f.seen.has(next)) throw new Error('Repeated page');
				if (next) f.seen.add(next);
				f.next = next;
				f.more = !!next;
				depth[source] = f.seen.size + Number(!next);
				if (!next) break;
			}
		} catch (error) {
			if (!current() || rejectedSession(error)) return;
			if (source === 'jira') rows.clear();
			else if (source === 'children') children.clear();
			else if (source === 'updates' || source === 'risks') notes[source] = [];
			else records.clear();
			if (source !== 'jira' && (error === 404 || error === 428)) {
				f.missing = true;
				connect = error === 428;
			} else f.unavailable = true;
			f.more = false;
		} finally {
			f.loading = false;
			check();
			emit();
		}
	}

	function dispose() {
		controller.abort();
		stopIssues();
		stopSession();
	}
	function rejectedSession(error: unknown) {
		if (!current() || !(error === 401 || (error instanceof JiraError && error.status === 401))) return false;
		clear();
		if (owner?.oauth) void revalidate(true);
		else fail(error);
		return true;
	}
	function check() {
		if (!controller.signal.aborted && !current()) clear();
	}
	function clear() {
		dispose();
		publish({ ...emptyPlanning(kind, !!target), jira: { unavailable: true } });
	}
	const stopIssues = issues.listen(check);
	const stopSession = me.listen(check);
	void load('jira');
	if (owner?.oauth && owner.sessionId) void load('graph');
	return {
		dispose,
		more(source: Source) {
			check();
			if (feeds[source].more || (source === 'risks' && selected && !depth.risks)) void load(source);
		}
	};
}
