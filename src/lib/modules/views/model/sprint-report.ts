// Chart calculations adapted from freethinkel/jiro 9ef5af0. The official board API remains usable independently.
import { sameSession } from '#lib/modules/issue/model/service-request.ts';
import { me } from '#lib/modules/session/model/session.model.ts';
import { validChart, type Chart } from '#lib/shared/jira/sprint-chart.ts';
import { api } from '#lib/shared/jira/api.ts';

/** An issue of a sprint's report; `added`: put in after the sprint started. */
export type ReportIssue = { key: string; summary: string; type: string; status: string; done: boolean; estimate: number | null; added: boolean };
export type Burn = { at: number; left: number };
/**
 * A sprint's report, as Jira's Sprint report page has it: its issues completed, not, and taken out, and how much was
 * left each moment (`unit`: the board's estimate, as story points; null: counted in issues).
 */
export type SprintReport = {
	name: string;
	goal?: string;
	start: number;
	end: number;
	/** When it was completed; none while it runs. */
	done?: number;
	unit: string | null;
	burn: Burn[];
	completed: ReportIssue[];
	open: ReportIssue[];
	removed: ReportIssue[];
};
/** A completed sprint on the velocity chart: what it set out to do and what it did, in the board's estimate. */
export type Velocity = { id: number; name: string; committed: number; completed: number };

/**
 * How much was left of the sprint at each change from its start (`c`: Jira's scope change burndown): an issue counts
 * from being added till done or taken out, by its estimate if any issue has one, else as one.
 */
export function burndown(c: any): { unit: string | null; burn: Burn[] } {
	const events = Object.entries<any[]>(c.changes ?? {}).map(([at, list]) => [+at, list] as const).sort((a, b) => a[0] - b[0]);
	const points = events.some(([, l]) => l.some((x) => x.statC?.newValue));
	const state = new Map<string, { in: boolean; done: boolean; est: number }>();
	const left = () => [...state.values()].reduce((n, s) => n + (s.in && !s.done ? (points ? s.est : 1) : 0), 0);
	const burn: Burn[] = [];
	for (const [at, list] of events) {
		if (at > c.startTime && !burn.length) burn.push({ at: c.startTime, left: left() });
		for (const x of list) {
			const s = state.get(x.key) ?? { in: false, done: false, est: 0 };
			if ('added' in x) s.in = !!x.added;
			if (x.column) s.done = !!x.column.done;
			if (x.statC) s.est = x.statC.newValue ?? 0;
			state.set(x.key, s);
		}
		if (at >= c.startTime) burn.push({ at, left: left() });
	}
	if (!burn.length) burn.push({ at: c.startTime, left: left() });
	return { unit: points ? (c.statisticField?.name ?? 'Points') : null, burn };
}

const reportIssue =
	(added: Record<string, boolean>) =>
	(i: any): ReportIssue => ({
		key: i.key,
		summary: i.summary ?? '',
		type: i.typeName ?? '',
		status: i.statusName ?? i.status?.name ?? '',
		done: !!i.done,
		estimate: i.estimateStatistic?.statFieldValue?.value ?? null,
		added: !!added[i.key]
	});

async function chart(name: Chart, query: string) {
	const account = me.get();
	const data = await api('GET', `greenhopper/1.0/rapid/charts/${name}?${query}`);
	if (!sameSession(account) || !validChart(name, data)) throw new Error('Unrecognized Jira report');
	return data;
}

export async function sprintReport(board: number, sprint: number): Promise<SprintReport> {
	const q = `rapidViewId=${board}&sprintId=${sprint}`;
	const [r, c] = await Promise.all([chart('sprintreport', q), chart('scopechangeburndownchart', q)]);
	const of = reportIssue(r.contents.issueKeysAddedDuringSprint ?? {});
	return {
		name: r.sprint.name,
		goal: r.sprint.goal || undefined,
		start: c.startTime,
		end: c.endTime,
		done: c.completeTime || undefined,
		...burndown(c),
		completed: (r.contents.completedIssues ?? []).map(of),
		open: (r.contents.issuesNotCompletedInCurrentSprint ?? []).map(of),
		removed: (r.contents.puntedIssues ?? []).map(of)
	};
}

/** The board's last completed sprints, the oldest first, as Jira's velocity chart has them. */
export async function velocity(board: number): Promise<Velocity[]> {
	const r = await chart('velocity', `rapidViewId=${board}`);
	const stat = r.velocityStatEntries ?? {};
	return (r.sprints ?? [])
		.map((s: any) => ({ id: s.id, name: s.name, committed: stat[s.id]?.estimated?.value ?? 0, completed: stat[s.id]?.completed?.value ?? 0, n: s.sequence ?? s.id }))
		.sort((a: any, b: any) => a.n - b.n)
		.map(({ n, ...v }: any) => v);
}

type SprintChoice = { id: number; name: string; state: 'active' | 'closed'; endDate?: string; completeDate?: string };

// The backlog endpoint lists closed sprints first. Don't offer a possibly stale selection from cached planning data.
export async function reportSprints(board: number) {
	const account = me.get();
	const found = new Map<number, SprintChoice>();
	for (let startAt = 0; ; ) {
		const page = await api('GET', `agile/1.0/board/${board}/sprint?state=active,closed&maxResults=50&startAt=${startAt}`);
		if (!sameSession(account) || !Array.isArray(page.values)) throw new Error('Sprints unavailable');
		const before = found.size;
		for (const item of page.values) {
			if (item.state === 'active' || item.state === 'closed') found.set(item.id, item);
		}
		if (page.isLast !== false) break;
		if (found.size === before) throw new Error('Incomplete sprint list');
		startAt += page.values.length;
	}
	const end = (s: SprintChoice) => Date.parse(s.completeDate || s.endDate || '') || 0;
	return [...found.values()].sort((a,b) => a.state === b.state ? end(b) - end(a) : a.state === 'active' ? -1 : 1);
}

// A live snapshot is independent of historical estimates, completion time and issues removed during a sprint.
export async function sprintSnapshot(board: number, sprint: number) {
	const account = me.get();
	const cloud = account?.kind === 'cloud';
	const query = `board/${board}/sprint/${sprint}/issue?fields=summary,status&maxResults=100`;
	const seen = new Set<string>();
	const issues = new Map<string, ReportIssue>();
	let cursor = '';
	for (;;) {
		const path = cloud ? `software/1.0/${query}${cursor}` : `agile/1.0/${query}&startAt=${issues.size}`;
		const page = await api('GET', path);
		if (!sameSession(account) || !Array.isArray(page.issues)) throw new Error('Sprint unavailable');
		const before = issues.size;
		for (const { key, fields } of page.issues) {
			if (!key || !fields.status?.statusCategory?.key) throw new Error('Incomplete issue');
			issues.set(key, { key, summary: fields.summary, status: fields.status.name, done: fields.status.statusCategory.key === 'done',
				estimate: null, added: false, type: '' });
		}
		if (cloud) {
			if (!page.nextPageToken && page.isLast !== false) break;
			if (!page.nextPageToken || seen.has(page.nextPageToken)) throw new Error('Incomplete sprint');
			seen.add(page.nextPageToken);
			cursor = '&nextPageToken=' + encodeURIComponent(page.nextPageToken);
		} else {
			if (page.isLast || issues.size >= page.total || (page.total == null && page.isLast !== false)) break;
			if (issues.size === before) throw new Error('Incomplete sprint');
		}
	}
	const rows = [...issues.values()];
	return { completed: rows.filter((i) => i.done), open: rows.filter((i) => !i.done) };
}
