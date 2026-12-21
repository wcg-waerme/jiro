import { computed } from 'nanostores';
import { me } from '#lib/modules/session/model/session.model.ts';
import { currentCloud } from './cloud-preference.ts';
import { defaultInboxDisplay, INBOX_PROPS, INBOX_TYPES, type InboxDisplay } from './inbox.ts';
import { INBOX_WINDOW_MS } from './inbox-triage.model.ts';
import { flag, invalidSetting, listOf, mergeSelection, oneOf, options, personalSetting } from './personal-setting.ts';
export { settingsStatus, retrySettings } from './personal-setting.ts';

export const SECTIONS = ['Favorites', 'Views', 'Boards', 'Spaces'] as const;
export type Section = typeof SECTIONS[number];
export const SORTS = { personal: 'Personal order', name: 'Alphabetical', used: 'Recently used', changed: 'Recently changed' };
export type Sort = keyof typeof SORTS;
type Sidebar = Record<Section, Sort> & { recent: string[] };
const automatic = oneOf(['name', 'used', 'changed']);
const destination = /^(?:mine|reported|recent|inbox|releases|[frb]-\d+|p-[a-zA-Z]\w*|i-[a-zA-Z]\w*-\d+)$/;
const sidebar = options<Sidebar>('', {
	Favorites: oneOf(Object.keys(SORTS)), Views: automatic, Boards: automatic, Spaces: automatic,
	recent: listOf((id) => typeof id === 'string' && destination.test(id))
});
export const sidebarSettings = sidebar.value;
export const sortOf = (section: Section, settings: Partial<Sidebar>): Sort =>
	settings[section] ?? (section === 'Favorites' ? 'personal' : 'name');

// Only destinations, no titles, queries, people or timestamps. Visits stay in memory until a
// section uses Recently used. Keep enough history for a quick return, even on a large site.
export const RECENT_LIMIT = 40;
let opened: string[] = [];
me.listen((_, previous) => {
	if (!currentCloud(previous)) opened = [];
});
function recents(ids: string[], previous: string[] = []) {
	return [...new Set([...ids, ...previous])].slice(0, RECENT_LIMIT);
}
export function visitDestination(id: string) {
	if (!destination.test(id)) return;
	const settings = sidebarSettings.get();
	if (!SECTIONS.some((section) => settings[section] === 'used')) {
		opened = recents([id], opened);
		return;
	}
	if (settings.recent?.[0] !== id) sidebar.edit((old) => ({ ...old, recent: recents([id], old.recent) }));
}
export function setSidebarSort(section: Section, sort: Sort) {
	const visits = sort === 'used' ? opened : [];
	if (visits.length) opened = [];
	sidebar.edit((old) => ({
		...old, [section]: sort,
		...(visits.length && { recent: recents(visits, old.recent) })
	}));
}

const inbox = options<InboxDisplay>('inbox', {
	priority: flag, include: listOf(oneOf(Object.keys(INBOX_TYPES))), priorityBadge: flag,
	group: oneOf(['date', 'space', 'type', 'none']), oldest: flag, unreadFirst: flag,
	showSnoozed: flag, show: listOf(oneOf(Object.keys(INBOX_PROPS)))
});
export const inboxDisplay = computed(inbox.value, (data): InboxDisplay => ({ ...defaultInboxDisplay, ...data }));
export function setInboxDisplay(patch: Partial<InboxDisplay>) {
	const before = inboxDisplay.get();
	inbox.edit((old) => {
		const next = { ...old, ...patch };
		if (patch.include) next.include = mergeSelection(before.include, patch.include, old.include);
		if (patch.show) next.show = mergeSelection(before.show, patch.show, old.show);
		return next;
	});
}

// A mark refers to one event within an issue. Its timestamp only expires the mark at the
// end of Inbox's two-week window. A newer event still follows the normal read history.
type Marks = Record<string, string>;
function decodeMarks(text: string): Marks {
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
function encodeMarks(data: Marks) {
	const text = Object.entries(data).map(([key, mark]) => {
		if (!/^[a-zA-Z]\w*-\d+$/.test(key) || !/^[chp][\w-]+~[0-9a-z]+$/.test(mark)) throw invalidSetting();
		return key + ':' + mark;
	}).join(',') || '-';
	decodeMarks(text);
	return text;
}
const unread = personalSetting<Marks>('unread', () => ({}), decodeMarks, encodeMarks);
export const manualUnread = unread.value;
export function setManualUnread(key: string, event?: { id: string; at: string }) {
	const before = manualUnread.get()[key];
	if (!event && !before) return;
	const mark = event && event.id + '~' + Date.parse(event.at).toString(36);
	unread.edit((old) => {
		if (mark) return { ...old, [key]: mark };
		if (old[key] !== before) return old; // Never clear a newer mark on a different device.
		const next = { ...old };
		delete next[key];
		return next;
	});
}

export const loadPersonalSettings = () => Promise.all([sidebar.sync(), inbox.sync(), unread.sync()]);
