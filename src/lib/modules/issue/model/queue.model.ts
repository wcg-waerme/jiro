// Writes Jira couldn't be reached for, kept and sent again in order once it answers.
import { atom } from 'nanostores';
import * as db from '#lib/shared/db/db.ts';
import { api, JiraError } from '#lib/shared/jira/api.ts';
import { fail, me, unreachable } from '#lib/modules/session/model/session.model.ts';
// a cycle, used only at run time: an issue is fetched after the writes before it, and fetched again after they are sent
import { open } from './issue.model.ts';

/** A write Jira couldn't be reached for: sent again, in order, when it can be. */
export type Pending = { key: string; method: string; path: string; body: unknown; label: string };
export const queue = atom<Pending[]>([]);
/** Something to tell the user that no caller is left to tell: a queued write Jira refused later. The page shows it. */
export const notice = atom('');

/**
 * One write. Jira's refusal throws (the caller puts its optimistic change back); no answer queues it and keeps the
 * change, to send when Jira answers again. True when Jira has it now.
 */
export async function send(key: string, method: string, path: string, body: unknown, label: string): Promise<boolean> {
	// behind the writes already waiting, so they reach Jira in the order they were made
	if (!queue.get().length) {
		try {
			// A queued replay must not outlive the page that removes it from storage.
			await api(method, path, body, { keepalive: method === 'POST' && path.endsWith('/comment') });
			return true;
		} catch (e) {
			if (!unreachable(e)) throw e;
		}
	}
	queue.set([...queue.get(), { key, method, path, body, label }]);
	db.set('queue', queue.get());
	flush();
	return false;
}

let flushing: Promise<void> | undefined;

/**
 * Sends the queued writes in order, one run at a time; stops at the first Jira still doesn't answer, or refuses the
 * session for (they wait for the next sign-in). A queued write Jira refuses is dropped with a notice. Each issue written is then fetched again: Jira's word replaces the optimistic
 * change, so a refused one goes away.
 */
export const flush = (): Promise<void> => (flushing ??= drain().finally(() => (flushing = undefined)));

async function drain() {
	const touched = new Set<string>();
	while (queue.get().length && me.get()) {
		const [w] = queue.get();
		try {
			await api(w.method, w.path, w.body);
		} catch (e) {
			if (unreachable(e)) break;
			// the session is gone, not the write refused: it waits for the next sign-in to this site
			if (e instanceof JiraError && e.status === 401) {
				fail(e);
				break;
			}
			notice.set(`${w.label} (${w.key}) was refused: ${(e as Error).message}`);
		}
		touched.add(w.key);
		queue.set(queue.get().slice(1));
		db.set('queue', queue.get());
	}
	for (const key of touched) open(key, true);
}
