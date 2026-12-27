import { atom, computed } from 'nanostores';
import { me } from '#lib/modules/session/model/session.model.ts';
import { currentCloud, privateSync } from './cloud-preference.ts';
import { decodeHistory, type History } from '#lib/shared/jira/personal-preferences.ts';
import { INBOX_WINDOW_MS, issueKey } from '#lib/shared/jira/inbox-triage.ts';
import { defaultInboxDisplay, inboxChecks, decodeMarks, encodeMarks, type InboxDisplay, type Marks } from '#lib/shared/jira/inbox-settings.ts';
import { mergeSelection, options, personalSetting } from './personal-setting.ts';
import { isDestination, sidebarChecks, SECTIONS, type OrderedSection, type Section, type Sidebar, type Sort } from '#lib/shared/jira/sidebar-preferences.ts';
import { movedOrder } from './sidebar.ts';
export { settingsStatus, retrySettings } from './personal-setting.ts';
export { SECTIONS, SORTS, type Section, type Sort, type OrderedSection } from '#lib/shared/jira/sidebar-preferences.ts';

const sidebar = options<Sidebar>('', sidebarChecks);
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
	if (!isDestination(id)) return;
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

export function moveDestination(section: OrderedSection, ids: readonly string[], from: number, to: number) {
	const key = `${section}Order` as const;
	if (me.get()?.kind !== 'cloud' || !ids[from] || !ids[to] || from === to || !sidebarChecks[key](ids)) return;
	sidebar.edit((old) => ({
		...old, [section]: 'personal',
		[key]: movedOrder(old[key] ?? [], old[section] === 'personal', ids, from, to)
	}));
}

export function resetSectionOrder(section: OrderedSection) {
	sidebar.edit((old) => {
		const next = { ...old };
		delete next[`${section}Order`];
		return next;
	});
}

const inbox = options<InboxDisplay>('inbox', inboxChecks);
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

/** The first device establishes the initial read boundary. New devices must never
 * mark everything that arrived before their own installation as read. */
export const inboxSince = atom(0);
const history = personalSetting<History>('read', () => ({ since: 0, through: {} }), decodeHistory, JSON.stringify);
export const readHistory = history.value;
async function loadHistory() {
	const account = me.get();
	if (!privateSync(account)) return;
	if (await history.sync() && currentCloud(account) && !readHistory.get().since) {
		const since = inboxSince.get() || Date.now();
		history.edit(old => old.since ? old : { ...old, since });
	}
}

export function readThrough(key: string, at: number) {
	if (!privateSync() || !issueKey.test(key) || !Number.isSafeInteger(at) || at < Date.now() - INBOX_WINDOW_MS) return;
	const first = inboxSince.get() || Date.now();
	history.edit(old => {
		const since = old.since || first;
		if (old.since && at <= Math.max(since, old.through[key] ?? 0)) return old;
		const through = at > since ? { ...old.through, [key]: at } : old.through;
		return { since, through };
	});
}

export const loadPersonalSettings = () => Promise.all([sidebar.sync(), inbox.sync(), unread.sync(), loadHistory()]);
