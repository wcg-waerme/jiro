import { expect, test } from 'bun:test';
import { defaultInboxDisplay as display, inboxFolder, inboxRows, type InboxFilter, type InboxItem } from '#lib/modules/views/model/inbox.ts';
import { normalize } from '#lib/shared/jira/api.ts';

const now = new Date(2026, 11, 5, 12).getTime();
const at = (hours: number) => new Date(now - 3600_000 * hours).toISOString();
const issues = {
	'A-1': normalize({ key: 'A-1', fields: { summary: 'Export report', status: { name: 'Open' }, project: { name: 'Reports' }, labels: ['csv'] } }),
	'B-2': normalize({ key: 'B-2', fields: { summary: 'Search', status: { name: 'Open' }, project: { name: 'Web' } } })
};
const item = (key: string, hour: number, kind: InboxItem['event']['kind'], unread = false): InboxItem => ({
	event: {
		key, kind, id: String(hour), at: at(hour),
		who: kind === 'mention' ? { name: 'Alex Blue', id: 'a' } : null,
		text: kind === 'mention' ? 'Please review' : 'Update'
	},
	folder: 'Inbox', unread
});
const filter: InboxFilter = { scope: 'All', type: '', query: '', unreadOnly: false };

test('Inbox matches events before collapsing updates on the same issue', () => {
	const items = [item('A-1', 1, 'status', true), item('A-1', 2, 'mention', true), item('B-2', 4, 'assigned')];
	const rows = (patch: Partial<InboxFilter>) => inboxRows(items, issues, display, { ...filter, ...patch }, now);
	expect(rows({})[0]).toMatchObject({ mention: true, unread: 2, last: { kind: 'status' } });
	expect(rows({ scope: 'Priority' }).map((r) => r.last.kind)).toEqual(['mention', 'assigned']);
	expect(rows({ scope: 'Other' }).map((r) => r.last.kind)).toEqual(['status']);
	expect(rows({ type: 'assigned', unreadOnly: true })).toEqual([]);
	expect(rows({ type: 'change' })[0].last.kind).toBe('status');
	expect(rows({ query: 'A-1 REPORT Blue csv Review' })[0].last.kind).toBe('mention');
	expect(rows({ type: 'change', query: 'review' })).toEqual([]);
});

test('Inbox orders groups by matching activity, with unread first independent of the chosen order', () => {
	const items = [item('B-2', 1, 'comment'), item('A-1', 24, 'mention', true), item('C-3', 72, 'failed', true)];
	const rows = (patch: Partial<typeof display>) => inboxRows(items, issues, { ...display, ...patch }, filter, now);
	expect(rows({}).map((r) => r.group)).toEqual(['Today', 'Yesterday', 'Earlier']);
	expect(rows({ group: 'space', unreadFirst: true }).map((r) => r.group)).toEqual(['Unread · Reports', 'Unread · No space', 'Read · Today']);
	expect(rows({ group: 'type', oldest: true }).map((r) => r.group)).toEqual(['Failed pipelines', 'Mentions', 'Today']);
	expect(rows({ group: 'none', unreadFirst: true }).map((r) => r.last.key)).toEqual(['A-1', 'C-3', 'B-2']);
	expect(items[0].event.key).toBe('B-2');
});

test('Inbox keeps dismissed activity out of new updates and restores a snooze at the exact boundary', () => {
	const old = item('A-1', 3, 'mention', true);
	const update = item('A-1', 1, 'comment', true);
	const state = { dismissedAt: old.event.at, snoozedUntil: at(0) };
	old.folder = inboxFolder(old.event, state, now - 1);
	update.folder = inboxFolder(update.event, state, now - 1);
	expect(old.folder).toBe('Dismissed');
	expect(update.folder).toBe('Snoozed');
	expect(inboxRows([update, old], issues, display, filter, now)).toEqual([]);
	expect(inboxRows([update, old], issues, { ...display, showSnoozed: true }, filter, now)[0].unread).toBe(1);
	expect(inboxRows([update, old], issues, display, { ...filter, type: 'Dismissed' }, now)[0].last).toEqual(old.event);
	expect(inboxFolder(update.event, state, now)).toBe('Inbox');
	expect(inboxFolder(old.event, state, now)).toBe('Dismissed');
});
