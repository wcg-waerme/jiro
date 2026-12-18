// Writes Jira couldn't be reached for, kept and sent again in order once it answers.
import { atom } from 'nanostores';
import * as db from '#lib/shared/db/db.ts';
import { api, JiraError } from '#lib/shared/jira/api.ts';
import { fail, me, unreachable } from '#lib/modules/session/model/session.model.ts';
// a cycle, used only at run time: an issue is fetched after the writes before it, and fetched again after they are sent
import { issues, open } from './issue.model.ts';

const MARKER = 'jiro.submission';
type Submission = { id: string; author: string; known: string[]; attempted: boolean };

/** A write Jira couldn't be reached for: sent again, in order, when it can be. */
export type Pending = { key: string; method: string; path: string; body: unknown; label: string; submission?: Submission };
export const queue = atom<Pending[]>([]);
/** Something to tell the user that no caller is left to tell: a queued write Jira refused later. The page shows it. */
export const notice = atom('');

/**
 * One write. Jira's refusal throws (the caller puts its optimistic change back); no answer queues it and keeps the
 * change, to send when Jira answers again. True when Jira has it now.
 */
export async function send(key: string, method: string, path: string, body: unknown, label: string): Promise<boolean> {
	// One id per press of Send. Capture what was already there before the first POST,
	// never on replay: after a reload the cached comments might include this submission.
	let submission: Submission | undefined;
	if (method === 'POST' && path.startsWith('api/3/') && path.endsWith('/comment')) {
		const known = (issues.get()[key]?.comments ?? []).filter((c) => !c.pending).map((c) => c.id);
		submission = { id: crypto.randomUUID(), author: me.get()!.user.id, known, attempted: false };
		body = { ...(body as object), properties: [{ key: MARKER, value: { id: submission.id } }] };
	}
	// behind the writes already waiting, so they reach Jira in the order they were made
	if (!queue.get().length) {
		try {
			// A queued replay must not outlive the page that removes it from storage.
			await api(method, path, body, { keepalive: method === 'POST' && path.endsWith('/comment') });
			return true;
		} catch (e) {
			if (!unreachable(e)) throw e;
			if (submission) submission.attempted = true;
		}
	}
	queue.set([...queue.get(), { key, method, path, body, label, ...(submission && { submission }) }]);
	await db.set('queue', queue.get());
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

// Only after a lost response. Jira returns newest first. Check properties only
// on new comments from this account, even if a busy issue needs several pages.
async function alreadyPosted(path: string, submission: Submission): Promise<boolean> {
	const known = new Set(submission.known);
	let offset = 0;
	for (;;) {
		const page = await api('GET', `${path}?orderBy=-created&maxResults=50&startAt=${offset}`);
		if (!Array.isArray(page.comments) || (page.startAt != null && page.startAt !== offset)) throw new Error('Invalid comment page');
		let reachedKnown = false;
		for (const c of page.comments) {
			if (!c.id) throw new Error('Missing comment ID');
			if (known.has(c.id)) {
				reachedKnown = true;
				continue;
			}
			if (c.author?.accountId && c.author.accountId !== submission.author) continue;
			try {
				const property = await api('GET', `api/3/comment/${encodeURIComponent(c.id)}/properties/${MARKER}`);
				if (!property.value?.id) throw new Error('Invalid comment property');
				if (property.value.id === submission.id) return true;
			} catch (e) {
				// An ordinary Jira comment has no Jiro marker.
				if (!(e instanceof JiraError && e.status === 404)) throw e;
			}
		}
		offset += page.comments.length;
		if (reachedKnown || (page.total != null && offset >= page.total)) return false;
		if (page.total == null) {
			if (page.comments.length < (page.maxResults ?? 50)) return false;
			throw new Error('Missing comment count');
		}
		if (!page.comments.length) throw new Error('Incomplete comment page');
	}
}

async function drain() {
	const touched = new Set<string>();
	while (queue.get().length && me.get()) {
		const [w] = queue.get();
		const submission = w.submission;
		if (submission && submission.author !== me.get()?.user.id) {
			notice.set(`Sign in with the original account to send your comment on ${w.key}.`);
			break;
		}
		let posted = false;
		if (submission?.attempted) {
			try {
				posted = await alreadyPosted(w.path, submission);
			} catch (e) {
				// A refused or incomplete confirmation is not a refused write. Keep it
				// and everything after it until the original request can be verified.
				if (e instanceof JiraError && e.status === 401) fail(e);
				else if (!(e instanceof TypeError)) notice.set(`Couldn’t confirm the comment on ${w.key}. It’s still queued.`);
				break;
			}
		}
		if (!posted) {
			if (submission && !submission.attempted) {
				// A reload during the very first queued attempt also needs confirmation.
				queue.set([{ ...w, submission: { ...submission, attempted: true } }, ...queue.get().slice(1)]);
				await db.set('queue', queue.get());
			}
			if (submission && submission.author !== me.get()?.user.id) break;
			try {
				await api(w.method, w.path, w.body);
			} catch (e) {
				if (unreachable(e)) break;
				if (e instanceof JiraError && e.status === 401) {
					fail(e);
					break;
				}
				notice.set(`${w.label} (${w.key}) was refused: ${(e as Error).message}`);
			}
		}
		touched.add(w.key);
		queue.set(queue.get().slice(1));
		await db.set('queue', queue.get());
	}
	for (const key of touched) open(key, true);
}
