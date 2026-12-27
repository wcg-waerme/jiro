import { flag, listOf, oneOf, type Check } from './setting-checks.ts';
import { INBOX_WINDOW_MS } from './inbox-triage.ts';

export const INBOX_TYPES = {
	mention: 'Mentions', assigned: 'Assigned to me', comment: 'Comments', change: 'Changes',
	failed: 'Failed pipelines', passed: 'Passed pipelines'
};
export const INBOX_PROPS = { avatar: 'Avatar', key: 'Key', status: 'Status', time: 'Time', preview: 'Preview' };
export type InboxType = keyof typeof INBOX_TYPES;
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

export const inboxChecks: Record<keyof InboxDisplay, Check> = {
	priority: flag, include: listOf(oneOf(Object.keys(INBOX_TYPES))), priorityBadge: flag,
	group: oneOf(['date', 'space', 'type', 'none']), oldest: flag, unreadFirst: flag,
	showSnoozed: flag, show: listOf(oneOf(Object.keys(INBOX_PROPS)))
};

const invalidSetting = () => new Error('Invalid personal settings.');
// A mark refers to one event within an issue. Its timestamp only expires the mark at the
// end of Inbox's two-week window. A newer event still follows the normal read history.
export type Marks = Record<string, string>;
export function decodeMarks(text: string): Marks {
	const marks: Marks = {};
	if (text === '-') return marks;
	const seen = new Set<string>();
	for (const row of text.split(',')) {
		const match = /^([a-zA-Z]\w*-\d+):([chp][\w-]+)~([0-9a-z]+)$/.exec(row);
		if (!match || seen.has(match[1])) throw invalidSetting();
		const [, key, id, stamp] = match;
		const at = parseInt(stamp, 36);
		if (!Number.isFinite(new Date(at).getTime()) || at.toString(36) !== stamp) throw invalidSetting();
		seen.add(key);
		if (at >= Date.now() - INBOX_WINDOW_MS) marks[key] = id + '~' + stamp;
	}
	return marks;
}
export function encodeMarks(data: Marks) {
	const text = Object.entries(data).map(([key, mark]) => {
		if (!/^[a-zA-Z]\w*-\d+$/.test(key) || !/^[chp][\w-]+~[0-9a-z]+$/.test(mark)) throw invalidSetting();
		return key + ':' + mark;
	}).join(',') || '-';
	decodeMarks(text);
	return text;
}
