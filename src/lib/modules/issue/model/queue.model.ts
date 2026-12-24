import { freshWork } from './work-people.ts';
import { UnresolvedPerson } from '#lib/shared/db/work-data.ts';
import { needsReview, replayNeedsReview, reviewClock, unmarkedComment, type Decision, type WorkAge } from './work-review.ts';
import { revalidate } from '#lib/modules/session/model/resume.model.ts';
// Pending writes, kept in order per issue until Jira answers.
import { atom } from 'nanostores';
import { toPm, type Adf } from '#lib/shared/jira/adf.ts';
import { holdDraft, restoreDraft } from './drafts.model.ts';
import { commentPages } from './comments.ts';
import { ordinaryCommentTarget, projectKind, sameSession } from './service-request.ts';
import * as db from '#lib/shared/db/db.ts';
import { api, JiraError, user, type Me } from '#lib/shared/jira/api.ts';
import { fail, me, unreachable } from '#lib/modules/session/model/session.model.ts';
// a cycle, used only at run time: an issue is fetched after the writes before it, and fetched again after they are sent
import { issues, open } from './issue.model.ts';

const MARKER = 'jiro.submission';
const COMMENT = /^api\/[23]\/issue\/[^/]+\/comment(?:\/[^/]+)?$/;
type Submission = { id: string; author: string; known: string[]; attempted: boolean };

/** A write awaiting confirmation, including a comment still in flight. */
export type Pending = WorkAge & { verifyPeople?: boolean; reviewRequired?: boolean; key: string; method: string; path: string; body: unknown; label: string; submission?: Submission };
export const queue = atom<Pending[]>([]);
/** Something to tell the user that no caller is left to tell: a queued write Jira refused later. The page shows it. */
export const notice = atom('');

type Receipt = { key: string; parentId: string; id?: string };
let posting: Promise<boolean | Receipt> | undefined;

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

const parentOf = (w: Pending) => w.method === 'POST' && w.path.endsWith('/comment') ?
	(w.body as { parentId?: string } | undefined)?.parentId : undefined;

class ReviewExpired extends Error {}

// A site ignoring parentId must never turn a restricted reply into a public comment.
// Check the source comment again after a reload or offline interval.
async function submit(write: Pending, session: Me | null, keepalive: boolean) {
	const { key, method, path, submission } = write;
	if (path.startsWith('servicedeskapi/')) throw new JiraError('Choose an audience in the service request.', 400);
	const body = await freshWork(write.body, session);
	const parentId = parentOf(write);
	if (parentId != null) {
		if (!sameSession(session)) throw new JiraError('Session changed. Sign in again.', 401);
		if (!submission || !parentId || session.kind !== 'cloud' || path !== `api/3/issue/${encodeURIComponent(key)}/comment`)
			throw new JiraError('Open this thread in Jira to reply.', 400);
		const parent = await api('GET', path + '/' + encodeURIComponent(parentId));
		if (!parent?.id || String(parent.id) !== parentId || parent.visibility != null || parent.jsdPublic === false || parent.parentId != null)
			throw new JiraError('The original comment or its visibility changed. Check the thread in Jira.', 400);
	}
	// The ticket may have moved while its parent comment was being read.
	if (COMMENT.test(path)) await checkComment(key, session);
	if (!sameSession(session) || !queue.get().includes(write)) throw new JiraError('Session changed. Sign in again.', 401);
	// A slow permission or people check can straddle the review deadline.
	const expired = () => !keepalive && needsReview(write);
	if (expired()) throw new ReviewExpired();
	if ((session.oauth || write.reviewedAt) && unmarkedComment(write)) {
		// No submission marker can resolve a lost response. Consume approval before dispatch.
		write.reviewRequired = true;
		queue.set([...queue.get()]);
		await db.writeQueue(queue.get());
	}
	if (submission && !submission.attempted) {
		// An offline preflight is safe to retry. Once POST may have left this tab, first reconcile its marker.
		await db.writeQueue(queue.get().map((w) => w === write ? { ...w, submission: { ...submission, attempted: true } } : w));
	}
	if (!sameSession(session) || !queue.get().includes(write)) throw new JiraError('Session changed. Sign in again.', 401);
	if (expired()) {
		// The PWA can sleep during a marker write. Nothing went to Jira yet.
		// On storage failure leave the conservative marker for reconciliation.
		if (submission && !submission.attempted) {
			try { await db.writeQueue(queue.get()); }
			catch { notice.set(key + ' · Check delivery before retrying.'); }
		}
		throw new ReviewExpired();
	}
	if (submission) submission.attempted = true;
	try {
		return await api(method, path, body, { keepalive });
	} catch (e) {
		if (parentId && submission && sameSession(session) && e instanceof JiraError && [401, 429].includes(e.status)) {
			submission.attempted = false;
			await db.writeQueue(queue.get());
		}
		throw e;
	}
}

// Verify the actual saved placement on the dedicated comment list. A successful
// POST is final even when this read fails or Jira saved a top-level comment.
async function refresh(key: string, session: Me, receipts: Receipt[]) {
	await open(key, true);
	if (!sameSession(session)) return;
	for (const r of receipts) {
		if (r.key !== key) continue;
		const saved = issues.get()[key]?.comments?.find((c) => !c.pending && c.id === r.id);
		if (!saved || saved.parentId !== r.parentId)
			notice.set(`Jira accepted your comment on ${key}, but ${saved ? 'saved it outside the selected thread' : 'the thread could not be verified'}. Check Jira before sending again.`);
	}
}

// Record the first attempt before it can reach Jira. Replays wait for this
// request while the page is alive, and verify its marker after a reload.
async function postComment(write: Pending, session: Me | null, queued?: () => void): Promise<boolean | Receipt> {
	try {
		await db.writeQueue(queue.get());
	} catch (e) {
		queue.set(queue.get().filter((entry) => entry !== write));
		throw e;
	}
	if (!sameSession(session) || !queue.get().includes(write)) throw new JiraError('Session changed. Sign in again.', 401);
	queued?.();
	let created;
	try {
		created = await submit(write, session, true);
	} catch (e) {
		if (e instanceof UnresolvedPerson) {
			if (sameSession(session)) await remove(write);
			throw e;
		}
		if (unreachable(e) || (parentOf(write) && e instanceof JiraError && e.status >= 500)) return false;
		if (sameSession(session) && e instanceof JiraError && e.status === 401) {
			fail(e);
			return false;
		}
		if (sameSession(session)) await remove(write);
		throw e;
	}
	if (!sameSession(session)) return false;
	await remove(write);
	const parentId = parentOf(write);
	return parentId ? { key: write.key, parentId, id: created?.id && String(created.id) } : true;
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
			const current = await freshWork(body, session);
			if (COMMENT.test(path)) await checkComment(key, session);
			if (!sameSession(session)) throw new JiraError('Session changed. Sign in again.', 401);
			await api(method, path, current, { keepalive: method === 'POST' && path.endsWith('/comment') });
			return true;
		} catch (e) {
			if (e instanceof UnresolvedPerson || !unreachable(e)) throw e;
			return false;
		}
	};
	if (direct && await attempt()) return true;
	const result = await serialized(async () => {
		if (!sameSession(session)) throw new JiraError('Session changed. Sign in again.', 401);
		const write = { savedAt: Date.now(), key, method, path, body, label, ...(submission && { submission }) };
		if (!queue.get().length && !posting) {
			if (submission) {
				submission.attempted = !parentOf(write);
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
		const pending = [...queue.get(), session?.oauth ? db.queuedWork(write) : write];
		await db.writeQueue(pending);
		queue.set(pending);
		queued?.();
		if (!direct) flush();
		return false;
	});
	// Opening an issue takes the queue lock again. Release the writer's lock first.
	if (typeof result === 'boolean') return result;
	if (sameSession(session)) await refresh(key, session, [result]);
	return true;
}

let flushing: Promise<void> | undefined;

/** Retry in order per issue, one run at a time. Stop on outages and expired sessions. */
export const flush = (): Promise<void> => (flushing ??= serialized(drain).finally(() => (flushing = undefined)));

// Token sessions have no OAuth resume probe. Verify the signed-in user before
// revealing local work or recording a review decision in either mode.
export async function reviewOwner(session: Me) {
	if (session.oauth) return await revalidate(true) && sameSession(session);
	const profile = await api('GET', 'api/2/myself');
	return profile?.active !== false && user(profile)?.id === session.user.id && sameSession(session);
}

// Re-read under the same cross-tab lock as replay. Never approve a replacement entry.
export async function approvePending(index: number, expected: Pending, decision: Decision = null) {
	const session = me.get();
	if (!session || !navigator.locks || !await reviewOwner(session)) return false;
	const approved = await serialized(async () => {
		const items = queue.get();
		if (!sameSession(session) || JSON.stringify(items[index]) !== JSON.stringify(expected)) return false;
		const clock = reviewClock(items[index], decision);
		if (!clock) return false;
		const next = items.map((entry, i) => i === index ? { ...entry, ...clock, reviewRequired: false } : entry);
		await db.writeQueue(next);
		if (!sameSession(session)) return false;
		queue.set(next);
		return true;
	});
	if (approved) await flush();
	return approved;
}

// An unresolvable reference must not trap the entire issue in the queue.
// Later edits may depend on the discarded change and require a separate decision.
export async function discardPending(index: number, expected: Pending) {
	const session = me.get();
	if (!session || !navigator.locks || !await reviewOwner(session)) return false;
	const discarded = await serialized(async () => {
		const items = queue.get();
		if (!sameSession(session) || JSON.stringify(items[index]) !== JSON.stringify(expected)) return false;
		const next = items.flatMap((entry, i) => i === index ? [] : [
			i > index && entry.key === expected.key ? { ...entry, reviewRequired: true } : entry
		]);
		await db.writeQueue(next);
		if (!sameSession(session)) return false;
		queue.set(next);
		return true;
	});
	if (discarded && sameSession(session) && !queue.get().some(w => w.key === expected.key))
		await refresh(expected.key, session, []);
	return discarded;
}

// Only after a lost response. Jira returns newest first. Check properties only
// on new comments from this account, even if a busy issue needs several pages.
async function alreadyPosted(path: string, submission: Submission, session: Me, threaded: boolean) {
	const known = new Set(submission.known);
	for await (const comments of commentPages(path, () => sameSession(session), true)) {
		let reachedKnown = false;
		for (const c of comments) {
			if (known.has(String(c.id))) {
				reachedKnown = true;
				continue;
			}
			if (c.author?.accountId && c.author.accountId !== submission.author) continue;
			try {
				if (!sameSession(session)) return;
				const property = await api('GET', `api/3/comment/${encodeURIComponent(c.id)}/properties/${MARKER}`);
				if (!property.value?.id) throw new Error('Invalid comment property');
				if (property.value.id === submission.id) return String(c.id);
			} catch (e) {
				// An ordinary Jira comment has no Jiro marker.
				if (!(e instanceof JiraError && e.status === 404)) throw e;
			}
		}
		if (reachedKnown && !threaded) return;
	}
}

function recoverComment(w: Pending, session: Me, uncertain = false) {
	const body = (w.body as { body?: string | Adf }).body;
	if (!body) return;
	const parentId = parentOf(w);
	const draft = typeof body === 'string' ? body : { ...toPm(body, issues.get()[w.key]?.attachments), ...(parentId && { replyTo: parentId }) };
	if (uncertain) holdDraft(session.site, session.user.id, w.key, draft, w.submission?.id);
	else restoreDraft(session.site, session.user.id, w.key, draft);
}

async function drain() {
	const touched = new Set<string>();
	const receipts: Receipt[] = [];
	const blocked = new Set<string>();
	const session = me.get();
	if (session?.oauth && queue.get().length && !await revalidate(true)) return;
	while (sameSession(session) && queue.get().length) {
		// A direct send can start while we persist the removal of the last entry.
		// Its refusal belongs to send() and its caller.
		if (posting) {
			await posting.catch(() => {});
			continue;
		}
		const w = queue.get().find((entry) => !blocked.has(entry.key));
		if (!w) break;
		if (replayNeedsReview(w, Date.now(), !!session.oauth)) {
			blocked.add(w.key);
			continue;
		}
		const submission = w.submission;
		if (submission && submission.author !== session.user.id) {
			notice.set(`Sign in with the original account to send your comment on ${w.key}.`);
			break;
		}
		const parentId = parentOf(w);
		let posted: string | undefined;
		if (submission?.attempted) {
			try {
				posted = await alreadyPosted(w.path, submission, session, !!parentId);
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
		if (!sameSession(session) || !queue.get().includes(w)) break;
		if (posted) {
			if (parentId) receipts.push({ key: w.key, id: posted, parentId });
		} else if (parentId && submission?.attempted) {
			// A reply can be invisible briefly or after a permissions change.
			// No marker is not proof of failure. Keep the text for manual review.
			recoverComment(w, session, true);
			notice.set(`Couldn’t confirm the reply on ${w.key}. Check Jira before resending. Your draft is saved for review.`);
		} else {
			try {
				const result = await submit(w, session, false);
				if (parentId) receipts.push({ key: w.key, id: result?.id && String(result.id), parentId });
			} catch (e) {
				if (e instanceof ReviewExpired) {
					blocked.add(w.key);
					continue;
				}
				if (e instanceof UnresolvedPerson && sameSession(session)) {
					const held = queue.get().map(entry => entry === w ? { ...w, reviewRequired: true } : entry);
					await db.writeQueue(held);
					queue.set(held);
					blocked.add(w.key);
					notice.set(w.key + ' · ' + e.message);
					continue;
				}
				if (unreachable(e) || (parentId && e instanceof JiraError && e.status >= 500) || !sameSession(session)) break;
				if (e instanceof JiraError && e.status === 401) {
					if (sameSession(session)) fail(e);
					break;
				}
				if (w.method === 'POST' && w.path.endsWith('/comment')) recoverComment(w, session);
				notice.set(`${w.label} (${w.key}) was refused: ${(e as Error).message}`);
			}
		}
		if (!sameSession(session) || !queue.get().includes(w)) break;
		touched.add(w.key);
		await remove(w);
	}
	if (sameSession(session)) for (const key of touched) void refresh(key, session, receipts);
}
