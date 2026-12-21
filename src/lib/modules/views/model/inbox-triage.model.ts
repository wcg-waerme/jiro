import { atom, onMount } from 'nanostores';
import { me } from '#lib/modules/session/model/session.model.ts';
import { cloudPreference, currentCloud, PARTS_LIMIT } from './cloud-preference.ts';

export type InboxEntry = { dismissedAt?: string; snoozedUntil?: string };
type Triage = Record<string, InboxEntry>;

export const INBOX_WINDOW_MS = 14 * 86400_000;
export const inboxTriage = atom<Triage>({});
export const canTriage = atom(false);
export const triageError = atom('');
export const triageNow = atom(Date.now());

onMount(triageNow, () => {
	const tick = () => triageNow.set(Date.now());
	tick();
	const timer = setInterval(tick, 60_000);
	return () => clearInterval(timer);
});

const invalid = () => new Error('Invalid Inbox preference. Jira was left unchanged.');
const issueKey = /^[a-zA-Z]\w*-\d+$/;

// Keep millisecond precision for changes in the same second. A snooze can cover newer activity
// without forgetting an earlier dismissal. Format: KEY-1:dismissed~until,KEY-2~until (base 36).
function encode(entries: Triage) {
	const text = Object.entries(entries).map(([key, { dismissedAt, snoozedUntil }]) =>
		key + (dismissedAt ? ':' + Date.parse(dismissedAt).toString(36) : '') +
		(snoozedUntil ? '~' + Date.parse(snoozedUntil).toString(36) : '')).join(',') || '-';
	if (text.length > PARTS_LIMIT) throw new Error(`Inbox is full (${PARTS_LIMIT} characters). Restore an item to make room.`);
	return text;
}

function timestamp(text: string) {
	const ms = parseInt(text, 36);
	const date = new Date(ms);
	if (!Number.isFinite(date.getTime()) || ms.toString(36) !== text) throw invalid();
	return date.toISOString();
}

// Only drop a dismissal once every event it covers has left Inbox, even for issues missing from this tab.
function active({ dismissedAt, snoozedUntil }: InboxEntry, now: number) {
	if (dismissedAt === undefined && snoozedUntil === undefined) throw invalid();
	const entry: InboxEntry = {};
	if (dismissedAt !== undefined && milliseconds(dismissedAt) >= now - INBOX_WINDOW_MS) entry.dismissedAt = dismissedAt;
	if (snoozedUntil !== undefined && milliseconds(snoozedUntil) > now) entry.snoozedUntil = snoozedUntil;
	return entry.dismissedAt || entry.snoozedUntil ? entry : undefined;
}

function milliseconds(value: string) {
	const ms = Date.parse(value);
	if (!Number.isFinite(ms) || new Date(ms).toISOString() !== value) throw invalid();
	return ms;
}

function decode(text: string): Triage {
	const entries: Triage = {};
	if (text === '-') return entries;
	if (text.length > PARTS_LIMIT) throw invalid();
	const seen = new Set<string>();
	const now = Date.now();
	for (const row of text.split(',')) {
		const match = /^([^:~]+)(?::([a-z0-9]+))?(?:~([a-z0-9]+))?$/.exec(row);
		if (!match || !issueKey.test(match[1]) || seen.has(match[1])) throw invalid();
		const [, key, dismissed, until] = match;
		seen.add(key);
		const entry = active({ dismissedAt: dismissed && timestamp(dismissed), snoozedUntil: until && timestamp(until) }, now);
		if (entry) entries[key] = entry;
	}
	return entries;
}

const preference = cloudPreference<Triage>('inbox', () => ({}), decode, encode);
let revision = 0;
let writing = false;

me.listen((_, previous) => {
	if (currentCloud(previous)) return;
	revision++;
	writing = false;
	canTriage.set(false);
	inboxTriage.set({});
	triageError.set('');
});

export async function loadTriage() {
	triageNow.set(Date.now());
	const account = me.get();
	if (account?.kind !== 'cloud' || writing) return;
	// A focus refresh may return after a newer refresh or a save.
	const reading = ++revision;
	try {
		const entries = await preference.read(account);
		if (reading !== revision) return;
		inboxTriage.set(entries);
		triageError.set('');
		canTriage.set(true);
	} catch (e) {
		if (reading !== revision) return;
		canTriage.set(false);
		triageError.set((e as Error).message);
	}
}

// The menu can outlive a refresh. Compare with what was visible when it opened.
export async function setInboxTriage(key: string, value: InboxEntry | null, before: InboxEntry | null = inboxTriage.get()[key] ?? null) {
	const account = me.get();
	if (!account || !canTriage.get()) throw new Error('Jira preferences are unavailable.');
	if (writing) throw new Error('Wait for the current Inbox change to save.');
	const saving = ++revision;
	writing = true;
	try {
		if (!issueKey.test(key)) throw invalid();
		const saved = await preference.change(account, (entries) => {
			const now = Date.now();
			const previous = before ? active(before, now) : undefined;
			const current = entries[key];
			if (previous?.dismissedAt !== current?.dismissedAt || previous?.snoozedUntil !== current?.snoozedUntil) {
				inboxTriage.set(entries);
				throw new Error('Inbox changed elsewhere. Review the updated item and try again.');
			}
			const next = value && active(value, now);
			if (value && !next) throw new Error('This Inbox change has expired. Refresh and try again.');
			if (next) entries[key] = next;
			else delete entries[key];
			return entries;
		});
		if (saving !== revision) throw new Error('The active account changed.');
		inboxTriage.set(saved);
		triageError.set('');
	} catch (e) {
		if (saving === revision) triageError.set((e as Error).message);
		throw e;
	} finally {
		if (saving === revision) writing = false;
	}
}
