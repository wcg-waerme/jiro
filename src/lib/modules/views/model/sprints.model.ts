// A Scrum board's sprints: the active and those to come, which its backlog lists (empty ones too); starting one,
// completing it, making the next. Moving one issue between them is an edit (edit.model.ts's toSprint).
import { atom } from 'nanostores';
import * as db from '#lib/shared/db/db.ts';
import { api, search, type Sprint } from '#lib/shared/jira/api.ts';
import { me } from '#lib/modules/session/model/session.model.ts';
import { issues, sprintChange } from '#lib/modules/issue/model/issue.model.ts';

/** Per board id: its sprints not yet completed, in Jira's order (the active first). */
export const sprints = atom<Record<number, Sprint[]>>({});

const sprintFrom = (s: any): Sprint => ({ id: s.id, name: s.name, state: s.state, start: s.startDate, end: s.endDate, goal: s.goal || undefined });

export function forgetSprints(board: number) {
	const { [board]: _, ...rest } = sprints.get();
	sprints.set(rest);
	db.set('sprints', rest);
}

export async function boardSprints(board: number, valid = () => true) {
	const values: Sprint[] = [];
	for (;;) {
		const r = await api('GET', `agile/1.0/board/${board}/sprint?state=active,future&maxResults=50&startAt=${values.length}`);
		if (!valid()) return [];
		values.push(...r.values.map(sprintFrom));
		if (r.isLast !== false || !r.values.length) break;
	}
	sprints.set({ ...sprints.get(), [board]: values });
	db.set('sprints', sprints.get());
	return values;
}

const DAY = 86_400_000;

/** Starts a sprint now, to its planned end if one is set and still ahead, else for two weeks (Jira's default). */
export async function startSprint(board: number, s: Sprint) {
	const fresh = (await boardSprints(board)).find((v) => v.id === s.id);
	if (!fresh || fresh.state !== 'future' || fresh.end !== s.end) throw new Error('Sprint changed. Check its dates before starting.');
	const now = new Date();
	const end = s.end && new Date(s.end) > now ? s.end : new Date(+now + 14 * DAY).toISOString();
	await api('POST', `agile/1.0/sprint/${s.id}`, { state: 'active', startDate: now.toISOString(), endDate: end });
	await boardSprints(board);
}

/**
 * Completes the sprint: its issues not done go first to `to` (a sprint to come, or the backlog: null), 50 at a time as
 * Jira takes them. Not queued offline: completing needs Jira there.
 */
export async function completeSprint(board: number, s: Sprint, open: string[], to: Sprint | null) {
	// A board can be filtered to just my issues or truncated. Never infer the entire sprint from those rows.
	const latest = await boardSprints(board);
	if (!latest.some((v) => v.id === s.id && v.state === 'active') || (to && !latest.some((v) => v.id === to.id && v.state === 'future')))
		throw new Error('Sprint changed. Check the source and destination again.');
	const live = await search(me.get()!.kind, `sprint = ${s.id} AND statusCategory != Done`, ['status'], 5001);
	const confirmed = new Set(open);
	if (live.length > 5000 || live.length !== confirmed.size || live.some((r) => !confirmed.has(r.key)))
		throw new Error('Open issues differ from this list. Clear filters and refresh before completing the sprint.');
	let moved = 0;
	try {
		while (moved < open.length) {
			const batch = open.slice(moved, moved + 50);
			await api('POST', to ? `agile/1.0/sprint/${to.id}/issue` : 'agile/1.0/backlog/issue', { issues: batch });
			moved += batch.length;
		}
		await api('POST', `agile/1.0/sprint/${s.id}`, { state: 'closed' });
	} catch (e) {
		if (!moved) throw e;
		throw new Error(`Moved ${moved} issues. Check the sprint before retrying. ${(e as Error).message}`);
	}
	// the done ones leave the backlog with it; the sync that follows has their new `updated`
	const all = { ...issues.get() };
	const changed = Object.values(all).filter((i) => i.sprint?.id === s.id);
	for (const i of changed) {
		// Closed sprint names stay in the detail history of completed issues.
		all[i.key] = { ...i, ...(confirmed.has(i.key) ? sprintChange(i, to) : { sprint: null }) };
	}
	issues.set(all);
	await db.putIssues(changed.map((i) => all[i.key]));
	await boardSprints(board);
}

/** The name after the last sprint's: its number plus one ("DEMO Sprint 4" → "DEMO Sprint 5"), else "<board> Sprint 1". */
export const nextName = (last: string | undefined, board: string) => (last?.match(/\d+$/) ? last.replace(/\d+$/, (n) => String(+n + 1)) : `${board} Sprint 1`);

/** Makes a sprint to come on the board, named after its last one. */
export async function createSprint(board: number, boardName: string) {
	const name = nextName(sprints.get()[board]?.at(-1)?.name, boardName);
	await api('POST', 'agile/1.0/sprint', { name, originBoardId: board });
	await boardSprints(board);
}
