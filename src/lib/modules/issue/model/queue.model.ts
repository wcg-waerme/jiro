// Pending writes, kept in order per issue until Jira answers.
import { atom } from 'nanostores';
import { toPm, type Adf } from '#lib/shared/jira/adf.ts';
import { restoreDraft } from './drafts.model.ts';
import { ordinaryCommentTarget, projectKind, sameSession } from './service-request.ts';
import * as db from '#lib/shared/db/db.ts';
import { api, JiraError, type Me } from '#lib/shared/jira/api.ts';
import { fail, me, unreachable } from '#lib/modules/session/model/session.model.ts';
// a cycle, used only at run time: an issue is fetched after the writes before it, and fetched again after they are sent
import { issues, open } from './issue.model.ts';

const MARKER = 'jiro.submission';
const COMMENT = /^api\/[23]\/issue\/[^/]+\/comment(?:\/[^/]+)?$/;
type Submission = { id: string; author: string; known: string[]; attempted: boolean };

/** A write awaiting confirmation, including a comment still in flight. */
export type Pending = { key: string; method: string; path: string; body: unknown; label: string; submission?: Submission };
export const queue = atom<Pending[]>([]);
/** Something to tell the user that no caller is left to tell: a queued write Jira refused later. The page shows it. */
export const notice = atom('');

let posting: Promise<boolean> | undefined;

// The PWA and another tab can share the same SQLite queue. Always reload it under the same
// account lock before replacing it, including on the very first direct comment submission.
function serialized<T>(fn: () => Promise<T>): Promise<T> {
	const account = me.get();
	if (!account || typeof window === 'undefined' || !navigator.locks) return fn();
	const owner = JSON.stringify([account.site, account.user.id]);
	return navigator.locks.request(`jiro:queue:${owner}`, async () => {
		const pending = await db.readQueue<Pending>();
		if (pending && sameSession(account)) queue.set(pending);
		return fn();
	});
}

async function remove(write: Pending) {
	if (!queue.get().includes(write)) return;
	queue.set(queue.get().filter((entry) => entry !== write));
	await db.writeQueue(queue.get());
}

// The issue can move to another project while an editor or a queued write is open.
// Recheck the live target and session immediately before any ordinary comment write.
async function checkComment(key: string, session: Me | null) {
	if (!sameSession(session)) throw new JiraError('Session changed. Sign in again.', 401);
	if (!await ordinaryCommentTarget(key)) throw new JiraError('Could not verify an ordinary Jira comment. Check the audience in Jira.', 400);
	if (!sameSession(session)) throw new JiraError('Session changed. Sign in again.', 401);
}

// Record the first attempt before it can reach Jira. Replays wait for this
// request while the page is alive, and verify its marker after a reload.
async function postComment(write: Pending, session: Me | null, queued?: () => void): Promise<boolean> {
	try {
		await db.writeQueue(queue.get());
	} catch (e) {
		queue.set(queue.get().filter((entry) => entry !== write));
		throw e;
	}
	if (!sameSession(session) || !queue.get().includes(write)) throw new JiraError('Session changed. Sign in again.', 401);
	queued?.();
	try {
		await checkComment(write.key, session);
		await api(write.method, write.path, write.body, { keepalive: true });
	} catch (e) {
		if (unreachable(e)) return false;
		if (sameSession(session) && e instanceof JiraError && e.status === 401) {
			fail(e);
			return false;
		}
		if (sameSession(session)) await remove(write);
		throw e;
	}
	if (sameSession(session)) await remove(write);
	return true;
}

/**
 * One write. Jira's refusal throws (the caller puts its optimistic change back); no answer queues it and keeps the
 * change, to send when Jira answers again. True when Jira has it now.
 */
export async function send(key: string, method: string, path: string, body: unknown, label: string, queued?: () => void): Promise<boolean> {
	// Service requests use their own visibility-aware, online-only endpoint.
	if (path.startsWith('servicedeskapi/') || (COMMENT.test(path) && issues.get()[key]?.project && projectKind(issues.get()[key]) === 'service'))
		throw new JiraError('Choose an audience in the service request.', 400);
	// One id per press of Send. Capture what was already there before the first POST,
	// never on replay: after a reload the cached comments might include this submission.
	let submission: Submission | undefined;
	if (method === 'POST' && path.startsWith('api/3/') && path.endsWith('/comment')) {
		const known = (issues.get()[key]?.comments ?? []).filter((c) => !c.pending).map((c) => c.id);
		submission = { id: crypto.randomUUID(), author: me.get()!.user.id, known, attempted: false };
		body = { ...(body as object), properties: [{ key: MARKER, value: { id: submission.id } }] };
	}
	const session = me.get();
	// Independent online edits may run concurrently. Only queue changes need serialization.
	const direct = !submission && !queue.get().length && !posting;
	const attempt = async () => {
		try {
			if (COMMENT.test(path)) await checkComment(key, session);
			await api(method, path, body, { keepalive: method === 'POST' && path.endsWith('/comment') });
			return true;
		} catch (e) {
			if (!unreachable(e)) throw e;
			return false;
		}
	};
	if (direct && await attempt()) return true;
	return serialized(async () => {
		if (!sameSession(session)) throw new JiraError('Session changed. Sign in again.', 401);
		const write = { key, method, path, body, label, ...(submission && { submission }) };
		if (!queue.get().length && !posting) {
			if (submission) {
				submission.attempted = true;
				queue.set([write]);
				posting = postComment(write, session, queued).finally(() => {
					posting = undefined;
					if (queue.get().length && sameSession(session)) flush();
				});
				return posting;
			}
			// A comment completed while this edit waited. Keep the edit's own error path.
			if (!direct && await attempt()) return true;
		}
		const pending = [...queue.get(), write];
		await db.writeQueue(pending);
		queue.set(pending);
		queued?.();
		if (!direct) flush();
		return false;
	});
}

let flushing: Promise<void> | undefined;

/** Retry in order per issue, one run at a time. Stop on outages and expired sessions. */
export const flush = (): Promise<void> => (flushing ??= serialized(drain).finally(() => (flushing = undefined)));

// Only after a lost response. Jira returns newest first. Check properties only
// on new comments from this account, even if a busy issue needs several pages.
async function alreadyPosted(path: string, submission: Submission, session: Me): Promise<boolean> {
	const known = new Set(submission.known);
	let offset = 0;
	for (;;) {
		if (!sameSession(session)) return false;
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
				if (!sameSession(session)) return false;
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
	const blocked = new Set<string>();
	const session = me.get();
	while (sameSession(session) && queue.get().length) {
		// A direct send can start while we persist the removal of the last entry.
		// Its refusal belongs to send() and its caller.
		if (posting) {
			await posting.catch(() => {});
			continue;
		}
		let w = queue.get().find((entry) => !blocked.has(entry.key));
		if (!w) break;
		const submission = w.submission;
		if (submission && submission.author !== session.user.id) {
			notice.set(`Sign in with the original account to send your comment on ${w.key}.`);
			break;
		}
		let posted = false;
		if (submission?.attempted) {
			try {
				posted = await alreadyPosted(w.path, submission, session);
			} catch (e) {
				if (e instanceof JiraError && e.status === 401) {
					if (sameSession(session)) fail(e);
					break;
				}
				if (e instanceof TypeError || (e instanceof JiraError && unreachable(e))) break;
				// Keep the uncertain comment and later changes to that issue. A
				// deleted or inaccessible ticket must not block unrelated work.
				notice.set(`Couldn’t confirm the comment on ${w.key}. It’s still queued.`);
				blocked.add(w.key);
				continue;
			}
		}
		if (!posted) {
			if (submission && !submission.attempted) {
				// A reload during the very first queued attempt also needs confirmation.
				const attempted = { ...w, submission: { ...submission, attempted: true } };
				queue.set(queue.get().map((entry) => entry === w ? attempted : entry));
				w = attempted;
				await db.writeQueue(queue.get());
			}
			if (!sameSession(session) || !queue.get().includes(w)) break;
			try {
				// Pre-upgrade comments carry no audience. Check the live ticket, not the
				// local cache, before replaying a Jira comment after a move or a reload.
				if (w.path.startsWith('servicedeskapi/')) throw new JiraError('Choose an audience in the service request.', 400);
				if (COMMENT.test(w.path)) await checkComment(w.key, session);
				if (!sameSession(session) || !queue.get().includes(w)) break;
				await api(w.method, w.path, w.body);
			} catch (e) {
				if (unreachable(e)) break;
				if (e instanceof JiraError && e.status === 401) {
					if (sameSession(session)) fail(e);
					break;
				}
				if (sameSession(session) && w.method === 'POST' && w.path.endsWith('/comment')) {
					const body = (w.body as { body?: string | Adf }).body;
					if (body) restoreDraft(session.site, session.user.id, w.key, typeof body === 'string' ? body : toPm(body, issues.get()[w.key]?.attachments));
				}
				notice.set(`${w.label} (${w.key}) was refused: ${(e as Error).message}`);
			}
		}
		if (!sameSession(session) || !queue.get().includes(w)) break;
		touched.add(w.key);
		await remove(w);
	}
	if (sameSession(session)) for (const key of touched) open(key, true);
}
