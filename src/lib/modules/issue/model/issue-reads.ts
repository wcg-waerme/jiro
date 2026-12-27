import { atom } from 'nanostores';
import * as db from '#lib/shared/db/db.ts';
import { withoutPrivateComments } from '#lib/shared/jira/issue-access.ts';
import { JiraError, type Issue } from '#lib/shared/jira/api.ts';
import { me } from '#lib/modules/session/model/session.model.ts';
import { sameSession } from './service-request.ts';

export const issues = atom<Record<string, Issue>>({});
// Lists can contain any issue. Detail and permission reads only need a fence for their own key.
export let accessRevision = 0;
const revisions = new Map<string, number>();
const hidden = new Set<string>();
const listeners = new Set<(key: string) => void>();
export const opening = new Map<string, { promise: Promise<void>; inbox: boolean; current: () => boolean }>();
const deleting = new Set<{ key: string }>();
let session = 0;

me.listen((_, previous) => {
	if (!previous || sameSession(previous)) return;
	session++;
	accessRevision++;
	revisions.clear();
	opening.clear();
	deleting.clear();
	hidden.clear();
});

export function readGuard(key?: string) {
	const owner = session;
	const version = () => key ? revisions.get(key) : accessRevision;
	const started = version();
	return () => owner === session && started === version();
}

export function invalidateIssueRead(key: string) {
	revisions.set(key, ++accessRevision);
}

// An optimistic deletion can hide the last private comment from the scan below.
export function trackCommentDeletion(issue: Issue) {
	if (withoutPrivateComments(issue) === issue) return;
	const pending = { key: issue.key };
	deleting.add(pending);
	return () => deleting.delete(pending);
}

// Withdraw previews and their source together before any asynchronous login
// probe. An unfinished read can contain a private reply we have never seen.
export function suspendCommentAccess(space?: string) {
	const all = issues.get();
	const changed: Record<string, Issue> = {};
	for (const issue of Object.values(all)) {
		if (space && issue.project.key !== space) continue;
		const safe = withoutPrivateComments(issue);
		if (safe !== issue) changed[issue.key] = safe;
	}
	const affected = new Set(Object.keys(changed));
	for (const key of [...opening.keys(), ...Array.from(deleting, item => item.key)]) {
		if (space && (all[key]?.project.key ?? key.split('-')[0]) !== space) continue;
		affected.add(key);
		if (all[key]?.detailed && !changed[key]) changed[key] = { ...all[key], detailed: undefined };
	}
	for (const key of affected) invalidateIssueRead(key);
	if (Object.keys(changed).length) issues.set({ ...all, ...changed });
	return affected.size > 0;
}

export function onIssueHidden(listener: (key: string) => void) {
	listeners.add(listener);
}

// A new primary read or a new search row is positive evidence. An old linked
// summary embedded in a different ticket is not.
export function confirmVisible(key: string) {
	hidden.delete(key);
}

export function visibleRefs(issue: Issue): Issue {
	if (!hidden.size) return issue;
	const parent = issue.parent && hidden.has(issue.parent.key);
	const children = issue.subtasks?.some(child => hidden.has(child.key));
	const links = issue.links?.some(link => hidden.has(link.issue.key));
	if (!parent && !children && !links) return issue;
	return {
		...issue,
		...(parent && { parent: null }),
		...(children && { subtasks: issue.subtasks!.filter(child => !hidden.has(child.key)) }),
		...(links && { links: issue.links!.filter(link => !hidden.has(link.issue.key)) })
	};
}

/** Only call after a current, primary issue GET. A failed component never proves loss of the ticket. */
export function hideOnDenial(key: string, error: unknown) {
	if (!(error instanceof JiraError) || ![403, 404].includes(error.status)) return false;
	invalidateIssueRead(key);
	hidden.add(key);
	const { [key]: _, ...others } = issues.get();
	const changed: Issue[] = [];
	for (const issue of Object.values(others)) {
		const next = visibleRefs(issue);
		if (next !== issue) changed.push(others[issue.key] = next);
	}
	const account = me.get();
	issues.set(others);
	if (account) void db.evictIssue(account, key);
	if (changed.length) void db.putIssues(changed);
	for (const listener of listeners) listener(key);
	return true;
}

// Rollbacks of a pending edit can arrive after the issue disappeared.
// Keep unsent work in its own stores, never revive a downloaded snapshot.
export function put(issue: Issue) {
	if (!issue.key || hidden.has(issue.key)) return;
	const next = visibleRefs(issue);
	issues.set({ ...issues.get(), [issue.key]: next });
	void db.putIssues([next]);
}
