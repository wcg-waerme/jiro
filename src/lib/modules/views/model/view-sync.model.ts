import { atom } from 'nanostores';
import * as db from '#lib/shared/db/db.ts';
import { and, api, FIELDS, JiraError, normalize, search, stale, user, type Issue, type View } from '#lib/shared/jira/api.ts';
import { fail, me, recover, unreachable } from '#lib/modules/session/model/session.model.ts';
import { confirmVisible, readGuard, visibleRefs } from '#lib/modules/issue/model/issue-reads.ts';
import { issues, sprintField, sprintOf } from '#lib/modules/issue/model/issue.model.ts';
import { flush, send } from '#lib/modules/issue/model/queue.model.ts';
import { sameSession } from '#lib/modules/issue/model/service-request.ts';
import { linked, mrFields, mrsIn } from '#lib/modules/issue/model/mr.model.ts';
import { boardSprints, forgetSprints } from './sprints.model.ts';
import { findFields } from './fields.model.ts';
import { boards, lists, type List } from './navigation.model.ts';

/** The most issues a view syncs at first: a list this long was cut there, and grows as its end is scrolled to. */
export const CAP = 5000;
/** How many more issues each scroll to a cut list's end brings. */
const STEP = 1000;
/**
 * How far each view's list reaches in this tab: CAP, and STEP more each time its end comes into view. A reload starts
 * at CAP again. ponytail: each sync asks again from the top to the reach (a light page per 100): a cursor kept per
 * view, if lists of tens of thousands come
 */
export const extent = atom<Record<string, number>>({});
const reach = (id: string) => extent.get()[id] ?? CAP;
/** Whether the view's list stopped at its reach: Jira has more. */
export const cut = (l: Record<string, List>, ext: Record<string, number>, id: string) => (l[id]?.keys.length ?? 0) >= (ext[id] ?? CAP);

/** The next STEP issues of a cut view, once its sync now running is done; true when the list grew. */
export async function more(view: View): Promise<boolean> {
	const valid = readGuard();
	await inflight.get(view.id)?.promise;
	if (!valid()) return false;
	const had = lists.get()[view.id]?.keys.length ?? 0;
	if (!cut(lists.get(), extent.get(), view.id)) return false;
	extent.set({ ...extent.get(), [view.id]: reach(view.id) + STEP });
	await sync(view, true);
	return (lists.get()[view.id]?.keys.length ?? 0) > had;
}

// a view synced this recently is not asked again on focus or on opening it
const FRESH = 30_000;

/** Ids of the views being synced now. */
export const syncing = atom<string[]>([]);

/** How the view's JQL orders by Jira's rank first, if it does: only there does an issue dragged up or down stay put. */
export const ranked = (jql: string): 'asc' | 'desc' | null => {
	const m = jql.match(/\border\s+by\s+rank\b(?:\s+(asc|desc))?\s*(?:,|$)/i);
	return m ? (m[1]?.toLowerCase() === 'desc' ? 'desc' : 'asc') : null;
};

/**
 * Puts the issue just before or after another in a view ordered by rank: shown at once, then Jira ranks it (queued
 * with no Jira); Jira's refusal puts the list back and throws.
 * ponytail: no ⌘Z (undo's steps are the issue model's, the lists are this one's): drag it back
 */
export async function rank(view: View, key: string, to: { before: string } | { after: string }, sourceId = view.id) {
	const dir = ranked(view.jql);
	const old = lists.get()[view.id];
	const other = 'before' in to ? to.before : to.after;
	if (!dir || !old || other === key) return;
	const keys = old.keys.filter((k) => k !== key);
	const n = keys.indexOf(other);
	if (n < 0) return;
	keys.splice('before' in to ? n : n + 1, 0, key);
	if (keys.join() === old.keys.join()) return;
	const keep = (l: List) => (lists.set({ ...lists.get(), [view.id]: l }), db.putList(view.id, l));
	const now = { ...old, keys };
	keep(now);
	// before on screen is a higher rank, unless the view lists the lowest first
	const above = 'before' in to === (dir === 'asc');
	try {
		await send(key, 'PUT', 'agile/1.0/issue/rank', { issues: [key], [above ? 'rankBeforeIssue' : 'rankAfterIssue']: other }, 'Reordering');
		// The filtered result can include cards outside the base board's current page.
		// Retain the base cache for offline use but reconcile with Jira on next display.
		const source = lists.get()[sourceId];
		if (sourceId !== view.id && source) {
			const dirty = { ...source, at: 0 };
			lists.set({ ...lists.get(), [sourceId]: dirty });
			db.putList(sourceId, dirty);
		}
	} catch (e) {
		// a sync since then has Jira's order already
		if (lists.get()[view.id] === now) keep(old);
		throw e;
	}
}

const inflight = new Map<string, { promise: Promise<void>; jql: string; valid: () => boolean }>();

// A later query can reuse the same view id before an earlier request finishes.
export function invalidate(id: string) {
	inflight.delete(id);
	syncing.set(syncing.get().filter((x) => x !== id));
	const { [id]: _, ...rest } = lists.get();
	lists.set(rest);
	db.putList(id, { keys: [], at: 0 });
}

/**
 * Syncs a view unless it was synced in the last `fresh` ms (`force`: anyway); one sync per view at a time. `quiet`: a
 * view synced in the background, whose refusal (a board whose filter the user can't see) is no error of the page's.
 */
export function sync(view: View, force = false, fresh = FRESH, quiet = false, peers: View[] = []): Promise<void> {
	// The rule set and Insights queries change independently of their stable cache slot.
	// An older in-flight response must not repopulate it after a change.
	const previous = inflight.get(view.id)?.jql ?? lists.get()[view.id]?.jql;
	if (!view.board && previous !== undefined && previous !== view.jql) invalidate(view.id);
	const at = lists.get()[view.id]?.at ?? 0;
	// an empty Search has nothing to ask (a board's JQL comes with its configuration)
	if (!me.get() || (!view.jql && !view.board) || (!force && Date.now() - at < fresh)) return Promise.resolve();
	const existing = inflight.get(view.id);
	if (existing?.valid()) return existing.promise;

	// One action can request the same search for several slots (Recent and
	// Inbox by default). Plan the recipients before sending anything. Each
	// slot still owns its freshness, edits, pagination and invalidation.
	const ids = [view.id];
	if (!view.board) for (const peer of peers) {
		if (peer.id === view.id || peer.board || peer.jql !== view.jql || reach(peer.id) !== reach(view.id)) continue;
		if (inflight.get(peer.id)?.valid()) continue;
		const list = lists.get()[peer.id];
		if (list?.jql === peer.jql && Date.now() - list.at < fresh) continue;
		ids.push(peer.id);
	}
	const valid = readGuard();
	const active = () => ids.filter(id => inflight.get(id)?.promise === promise);
	const promise: Promise<void> = run(view, quiet, active, valid).finally(() => {
		const done = active();
		for (const id of done) inflight.delete(id);
		syncing.set(syncing.get().filter(id => !done.includes(id)));
	});
	for (const id of ids) inflight.set(id, { promise, jql: view.jql, valid });
	syncing.set([...new Set([...syncing.get(), ...ids])]);
	return promise;
}

/**
 * With an empty OAuth cache every row needs list fields. Ask for them directly on each page.
 * Once any issues are cached, keep using a small timestamp query and fetch only changes in full.
 */
async function run(view: View, quiet: boolean, active: () => string[], authorized: () => boolean) {
	const account = me.get()!;
	const { kind } = account;
	const valid = () => active().length > 0 && sameSession(account) && authorized();
	const limit = reach(view.id);
	try {
		// the user's own changes first: what the sync fetches then has them
		await flush();
		if (!valid()) return;
		// a board's filter and columns change in Jira now and then: read again hourly
		if (view.board && (!view.jql || Date.now() - (view.board.resolved ?? 0) > 3600_000)) view = await resolveBoard(view, valid);
		if (!valid()) return;
		// a Scrum board's sprints to come, empty ones too: its backlog lists them
		if (view.board?.type === 'scrum') {
			try {
				await boardSprints(view.board.id, valid);
			} catch (e) {
				if (!valid()) return;
				if (!(e instanceof JiraError) || ![403, 404].includes(e.status)) throw e;
				forgetSprints(view.board.id);
			}
		}
		// to the view's reach (`extent`): 5000 at first, more as its end is scrolled to
		// the fields MR links were seen in: the rows show their pipelines without being opened
		if (!valid()) return;
		const [team, start, reviewer] = await findFields();
		if (!valid()) return;
		const fields = [...FIELDS, ...[team, start, reviewer, sprintField.get()].filter((f): f is string => !!f)];
		const mr = mrFields(issues.get());
		const cold = account.oauth && kind === 'cloud' && !Object.keys(issues.get()).length;
		const rows = await search(kind, view.jql, cold ? [...new Set([...fields, ...mr])] : ['updated', ...mr], limit, valid);
		if (!valid()) return;
		const fresh: Record<string, Issue> = {};
		function collect(batch: any[]) {
			for (const r of batch) {
				// comments and transitions stay from the last time it was opened, until it is opened again
				const previous = issues.get()[r.key];
				const incoming = normalize(r);
				fresh[r.key] = { ...previous, parent: null, ...incoming };
				if (previous && incoming.status.id !== previous.status.id) fresh[r.key].transitions = undefined;
				sprintOf(fresh[r.key], r);
				if (team) fresh[r.key].team = r.fields[team]?.name || r.fields[team]?.title || r.fields[team]?.value || null;
				if (start) fresh[r.key].start = r.fields[start]?.slice(0, 10) || null;
				if (reviewer) fresh[r.key].reviewers = [r.fields[reviewer] ?? []].flat().flatMap((u) => user(u) ?? []);
			}
		}
		if (cold) collect(rows);
		else {
			const cached = issues.get();
			const keys = stale(cached, rows.map((r) => ({ key: r.key, updated: r.fields.updated })));
			// Old entries do not identify service desks or (before v12) the sprint.
			const changed = new Set(keys);
			const needSprint = view.board?.type === 'scrum' && sprintField.get();
			for (const { key } of rows) {
				if (!changed.has(key) && (cached[key]?.project.type === undefined || (needSprint && cached[key]?.sprint === undefined))) keys.push(key);
			}
			for (let i = 0; i < keys.length; i += 100) {
				const batch = await search(kind, `key in (${keys.slice(i, i + 100).join(',')})`, fields, 1000, valid);
				// Never restore fields or list membership after a newer access denial or a change of account.
				if (!valid()) return;
				collect(batch);
			}
		}
		for (const key of Object.keys(fresh)) confirmVisible(key);
		for (const key of Object.keys(fresh)) fresh[key] = visibleRefs(fresh[key]);
		const list = { keys: rows.map((r) => r.key).filter(key => fresh[key] || issues.get()[key]), at: Date.now(), jql: view.jql };
		const recipients = active();
		issues.set({ ...issues.get(), ...fresh });
		const next = { ...lists.get() };
		for (const id of recipients) next[id] = { ...list };
		lists.set(next);
		if (mr.length) linked.set({ ...linked.get(), ...Object.fromEntries(rows.map((r) => [r.key, mr.flatMap((f) => mrsIn(r.fields[f]))])) });
		recover();
		const updates = Object.values(fresh);
		if (updates.length) db.putIssues(updates);
		for (const id of recipients) db.putList(id, list);
	} catch (e) {
		if (!valid()) return;
		if (quiet && !unreachable(e)) console.warn('A view could not be refreshed.');
		else fail(e);
	}
}

/**
 * A board's JQL and columns from its configuration: its filter's JQL, narrowed by a Kanban board's sub-query, or on a
 * Scrum board to its backlog: the issues in sprints not yet completed, and the rest not done. Its board shows the
 * active sprint's.
 */
async function resolveBoard(view: View, valid: () => boolean): Promise<View> {
	const c = await api('GET', `agile/1.0/board/${view.board!.id}/configuration`);
	if (!valid()) return view;
	const f = await api('GET', `api/2/filter/${c.filter.id}`);
	if (!valid()) return view;
	let jql: string = f.jql;
	if (c.subQuery?.query) jql = and(jql, c.subQuery.query);
	if (view.board!.type === 'scrum') jql = and(jql, 'sprint in openSprints() OR statusCategory != Done');
	const columns = c.columnConfig.columns.filter((col: any) => col.statuses.length).map((col: any) => ({ name: col.name, statuses: col.statuses.map((s: any) => String(s.id)) }));
	const current = boards.get().find((b) => b.id === view.id) ?? view;
	const resolved = { ...current, jql, board: { ...current.board!, columns, resolved: Date.now() } };
	boards.set(boards.get().map((b) => (b.id === view.id ? resolved : b)));
	db.set('boards', boards.get());
	return resolved;
}
