import type { Event } from '#lib/modules/issue/model/events.ts';
import type { Issue } from '#lib/shared/jira/api.ts';

export const INBOX_TYPES = {
	mention: 'Mentions', assigned: 'Assigned to me', comment: 'Comments', change: 'Changes',
	failed: 'Failed pipelines', passed: 'Passed pipelines'
};
export const INBOX_PROPS = { avatar: 'Avatar', key: 'Key', status: 'Status', time: 'Time', preview: 'Preview' };
export type InboxType = keyof typeof INBOX_TYPES;
export type InboxFolder = 'Inbox' | 'Snoozed' | 'Dismissed';
export type InboxItem = { event: Event; folder: InboxFolder; unread: boolean };
export type InboxDisplay = {
	priority: boolean;
	include: InboxType[];
	priorityBadge: boolean;
	group: 'date' | 'space' | 'type' | 'none';
	oldest: boolean;
	unreadFirst: boolean;
	showSnoozed: boolean;
	show: (keyof typeof INBOX_PROPS)[];
};
export const defaultInboxDisplay: InboxDisplay = {
	priority: true, include: ['mention', 'assigned', 'failed'], priorityBadge: false,
	group: 'date', oldest: false, unreadFirst: false, showSnoozed: false,
	show: ['avatar', 'key', 'status', 'time', 'preview']
};
export type InboxFilter = {
	scope: 'All' | 'Priority' | 'Other';
	type: InboxType | 'Snoozed' | 'Dismissed' | '';
	unreadOnly: boolean;
	query: string;
};
export const defaultInboxFilter: InboxFilter = { scope: 'All', type: '', query: '', unreadOnly: false };
export type InboxRow = { last: Event; unread: number; mention: boolean; group: string; folder: InboxFolder };

export const inboxType = (e: Event): InboxType => e.kind === 'status' ? 'change' : e.kind;

/** Dismiss only through the event acted on. Snoozing holds even newer activity until the chosen time. */
export function inboxFolder(e: Event, state: { dismissedAt?: string; snoozedUntil?: string } | undefined, now: number): InboxFolder {
	if (state?.dismissedAt && Date.parse(e.at) <= Date.parse(state.dismissedAt)) return 'Dismissed';
	if (state?.snoozedUntil && Date.parse(state.snoozedUntil) > now) return 'Snoozed';
	return 'Inbox';
}

/** Keep the newest matching event per issue. A later update must not mask a mention or a search hit. */
export function inboxRows(items: readonly InboxItem[], issues: Record<string, Issue>, display: InboxDisplay, filter: InboxFilter, now: number) {
	const byKey = new Map<string, InboxRow>();
	const terms = filter.query.toLowerCase().trim().split(/\s+/).filter(Boolean);
	const archive = filter.type === 'Snoozed' || filter.type === 'Dismissed';
	for (const { event: e, unread, folder } of items) {
		if (filter.unreadOnly && !unread) continue;
		if (archive ? folder !== filter.type : folder !== 'Inbox' && !(display.showSnoozed && folder === 'Snoozed')) continue;
		const type = inboxType(e);
		if (!archive && filter.type && filter.type !== type) continue;
		if (display.priority && filter.scope !== 'All' && display.include.includes(type) !== (filter.scope === 'Priority')) continue;
		if (terms.length) {
			const i = issues[e.key];
			const text = [e.key, i?.summary, e.who?.name, e.text, i?.assignee?.name, i?.reporter?.name, i?.project.name,
				i?.status.name, i?.labels.join(' '), INBOX_TYPES[type]].join(' ').toLowerCase();
			if (!terms.every((term) => text.includes(term))) continue;
		}
		const row = byKey.get(e.key) ?? { last: e, unread: 0, mention: false, group: '', folder };
		if (unread) {
			row.unread++;
			if (e.kind === 'mention') row.mention = true;
		}
		byKey.set(e.key, row);
	}

	const rows = [...byKey.values()];
	if (display.oldest) rows.reverse();
	if (display.unreadFirst) rows.sort((a, b) => Number(!!b.unread) - Number(!!a.unread));
	const midnight = new Date(now);
	const today = midnight.setHours(0, 0, 0, 0);
	const yesterday = midnight.setDate(midnight.getDate() - 1);
	const groups = new Map<string, InboxRow[]>();
	for (const row of rows) {
		const { last } = row;
		const at = Date.parse(last.at);
		const day = at >= today ? 'Today' : at >= yesterday ? 'Yesterday' : 'Earlier';
		const group = display.group === 'none' ? '' : !row.unread || display.group === 'date' ? day :
			display.group === 'space' ? issues[last.key]?.project.name ?? 'No space' : INBOX_TYPES[inboxType(last)];
		row.group = display.unreadFirst ? [row.unread ? 'Unread' : 'Read', group].filter(Boolean).join(' · ') : group;
		const section = groups.get(row.group) ?? [];
		section.push(row);
		groups.set(row.group, section);
	}
	return [...groups.values()].flat();
}
