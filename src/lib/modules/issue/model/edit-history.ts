import { atom } from 'nanostores';
import * as db from '#lib/shared/db/db.ts';
import type { Item, Ref, Rich, Sprint, User } from '#lib/shared/jira/api.ts';

/**
 * The change that takes another back, as data: it outlives a reload (kept in SQLite). An issue's old value by what it
 * showed: a priority, type or option by its name, a status by its id, found again on the way back.
 */
export type Step =
	| { do: 'rename'; key: string; summary: string }
	| { do: 'describe'; key: string; description: Rich }
	| { do: 'assign'; key: string; user: User | null }
	| { do: 'priority' | 'type'; key: string; name: string | null }
	| { do: 'labels'; key: string; labels: string[] }
	| { do: 'field'; key: string; id: string; name: string; items: Item[] }
	| { do: 'status'; key: string; id: string; name: string }
	| { do: 'estimate'; key: string; seconds: number }
	| { do: 'watch'; key: string; on: boolean }
	| { do: 'sprint'; key: string; sprint: Sprint | null }
	| { do: 'unlink'; key: string; other: string; label: string }
	| { do: 'link'; key: string; label: string; issue: Ref }
	| { do: 'all'; steps: Step[] };
export type Undo = { label: string; step: Step };

/** The last changes that can be taken back, newest last: 30, this site's, kept across reloads. */
export const undos = atom<Undo[]>([]);
const keepUndos = (u: Undo[]) => (undos.set(u.slice(-30)), db.set('undo', undos.get()));
// a change to several issues collects theirs here, to be taken back as one
let batch: Undo[] | null = null;
// an undo running: the changes it makes aren't themselves remembered
let undoing = false;

/** Remembers how to take back the change about to go out; answers how to forget it, when Jira refuses the change. */
export function remember(key: string, label: string, step: Step): () => void {
	if (undoing) return () => {};
	const u = { label: `${label} (${key})`, step };
	if (batch) batch.push(u);
	else keepUndos([...undos.get(), u]);
	return () => {
		if (batch?.includes(u)) batch.splice(batch.indexOf(u), 1);
		else keepUndos(undos.get().filter((x) => x !== u));
	};
}

/** Takes the last change back (⌘Z); answers what it was, or null when nothing is left to undo. */
export async function undoLast(apply: (step: Step) => Promise<unknown>): Promise<string | null> {
	const u = undos.get().at(-1);
	if (!u) return null;
	keepUndos(undos.get().slice(0, -1));
	undoing = true;
	try {
		await apply(u.step);
	} finally {
		undoing = false;
	}
	return u.label;
}

/**
 * Does `fn` to each issue, a few at a time (not a hundred requests at once); answers what Jira refused, as one message,
 * or '' when all went through.
 */
export async function each(keys: string[], fn: (key: string) => Promise<unknown>): Promise<string> {
	const failed: string[] = [];
	const rest = [...keys];
	const worker = async () => {
		for (let k = rest.shift(); k; k = rest.shift()) await fn(k).catch((e) => failed.push((e as Error).message));
	};
	// the changes to them all are one undo; a reading run (transitions) has none to collect
	const outer = batch;
	const mine: Undo[] = (batch = []);
	try {
		await Promise.all(Array.from({ length: 4 }, worker));
	} finally {
		batch = outer;
	}
	if (mine.length) {
		const u = { label: `${mine.length} changes`, step: { do: 'all', steps: mine.map((x) => x.step) } as Step };
		if (batch) batch.push(u);
		else keepUndos([...undos.get(), u]);
	}
	return failed.length ? `${failed.length} of ${keys.length} failed: ${failed[0]}` : '';
}
