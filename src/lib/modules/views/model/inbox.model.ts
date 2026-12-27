import { atom, computed } from 'nanostores';
import { canCache } from '#lib/shared/db/db.ts';
import type { Issue } from '#lib/shared/jira/api.ts';
import { me, offline } from '#lib/modules/session/model/session.model.ts';
import { issues, look, readInboxIssue, seen } from '#lib/modules/issue/model/issue.model.ts';
import { sameSession } from '#lib/modules/issue/model/service-request.ts';
import { eventsOf, type Event } from '#lib/modules/issue/model/events.ts';
import { pipelineEvents } from '#lib/modules/issue/model/mr.model.ts';
import { inboxFolder, inboxType, type InboxItem } from './inbox.ts';
import { inboxDisplay, inboxSince, manualUnread, readHistory, readThrough, setManualUnread } from './personal-settings.model.ts';
export { inboxSince } from './personal-settings.model.ts';
import { INBOX_WINDOW_MS, inboxTriage, triageNow } from './inbox-triage.model.ts';
import { INBOX, lists, listed } from './navigation.model.ts';

/** Inbox's events, newest first: others' comments and changes on its issues, as far as they were fetched. */
export const inbox = computed([issues, lists, me, pipelineEvents, triageNow], (all, l, m, pipelines, now) => {
	if (!m) return [];
	const since = now - INBOX_WINDOW_MS;
	return [...listed(all, l, INBOX.id).flatMap((i) => eventsOf(i, m.user)), ...pipelines]
		.filter((e) => all[e.key] && Date.parse(e.at) >= since)
		.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
});
// A pipeline can finish after Jira's updated timestamp. Keep that read boundary separate
// from both the issue's actual update time and synced manual unread marks.
const readPipelines = atom<Record<string, number>>({});
export function markInboxUnread(e: Event) {
	setManualUnread(e.key, e);
}
export function markInboxRead(key: string) {
	setManualUnread(key);
	const issue = issues.get()[key];
	if (issue) look(issue);
	const latest = inbox.get().find((e) => e.key === key);
	// A direct link can be opened before the Inbox list arrives. Sync only activity
	// that is already visible, not the timestamp of an unrelated issue update.
	const user = me.get()?.user;
	const visible = issue && user ? eventsOf(issue, user).at(-1) : undefined;
	const at = Math.max(latest ? Date.parse(latest.at) || 0 : 0, visible ? Date.parse(visible.at) || 0 : 0);
	if (at) readThrough(key, at);
	const pipeline = at && (!issue || at > Date.parse(issue.updated)) ? at : undefined;
	const old = readPipelines.get();
	if (old[key] === pipeline) return;
	const next = { ...old };
	if (pipeline) next[key] = pipeline;
	else delete next[key];
	readPipelines.set(next);
}
/** Called only when the issue detail is actually in view, never while warming the Inbox. */
export function lookInboxIssue(issue: Issue) {
	markInboxRead(issue.key);
}
export const fresh = (s: Record<string, string>, e: Event) => {
	const remote = readHistory.get();
	return manualUnread.get()[e.key]?.startsWith(e.id + '~') ||
		Date.parse(e.at) > Math.max(remote.since || inboxSince.get(), remote.through[e.key] ?? 0,
			readPipelines.get()[e.key] ?? 0, s[e.key] ? Date.parse(s[e.key]) : 0);
};
export const inboxItems = computed([inbox, seen, inboxSince, manualUnread, readPipelines, inboxTriage, triageNow, readHistory], (events, s, _since, _marks, _read, triage, now): InboxItem[] =>
	events.map((event) => ({ event, unread: fresh(s, event), folder: inboxFolder(event, triage[event.key], now) })));
/** Badge scope is independent of search and display filters. */
export const unreadInbox = computed([inboxItems, inboxDisplay], (items, display) => items
	.filter(({ event, folder, unread }) => unread && folder === 'Inbox' &&
		(!display.priority || !display.priorityBadge || display.include.includes(inboxType(event))))
	.map(({ event }) => event));

/**
 * A system notification of each new mention or failed pipeline while Jiro's tab is in the background, once the user
 * allowed them; `onclick`: its issue, on a click. Returns the unsubscribe.
 */
export function notifyInbox(onclick: (key: string) => void) {
	const start = Date.now();
	const told = new Set<string>();
	// Record arrivals even while hidden. Restoring, unsnoozing or changing the badge must not replay them.
	return inbox.subscribe((events) => {
		for (const e of events) {
			if ((e.kind !== 'mention' && e.kind !== 'failed') || Date.parse(e.at) < start) continue;
			const id = `${e.key}/${e.id}`;
			if (told.has(id)) continue;
			told.add(id);
			if (!fresh(seen.get(), e) || inboxFolder(e, inboxTriage.get()[e.key], triageNow.get()) !== 'Inbox') continue;
			if (!document.hidden || typeof Notification === 'undefined' || Notification.permission !== 'granted') continue;
			const account = me.get();
			const { key, id: eventId } = e;
			const n = account?.oauth && !canCache()
				? new Notification('Jiro', { body: 'You have a new notification.' })
				: new Notification(`${e.key} ${issues.get()[e.key]?.summary ?? ''}`, { body: e.kind === 'mention' ? `${e.who?.name ?? 'Someone'}: ${e.text}` : e.text, tag: id });
			n.onclick = () => {
				if (sameSession(account) && inbox.get().some(item => item.key === key && item.id === eventId)) {
					focus();
					onclick(key);
				}
				n.close();
			};
		}
	});
}

// A denied sub-page stays retryable. Resume after the last attempted key
// so a permanently incomplete first batch cannot block the rest of the list.
let lastAttempt: string | undefined;
me.listen((_, previous) => {
	if (!previous || !sameSession(previous)) {
		lastAttempt = undefined;
		readPipelines.set({});
	}
});

/** Refresh up to twenty changed issues per pass, one at a time. */
export async function fillInbox() {
	const account = me.get();
	const behind = listed(issues.get(), lists.get(), INBOX.id).filter((i) => i.detailed !== i.updated);
	const start = behind.findIndex(i => i.key === lastAttempt) + 1;
	for (let n = 0; n < Math.min(20, behind.length); n++) {
		const { key } = behind[(start + n) % behind.length];
		if (!sameSession(account) || offline.get()) return;
		// The user may already have opened this issue while the queue drained.
		const issue = issues.get()[key];
		if (issue && issue.detailed !== issue.updated) {
			lastAttempt = key;
			await readInboxIssue(key);
		}
	}
}
