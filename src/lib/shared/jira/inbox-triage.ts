export type InboxEntry = { dismissedAt?: string; snoozedUntil?: string };
export type Triage = Record<string, InboxEntry>;

export const INBOX_WINDOW_MS = 14 * 86400_000;
export const invalid = () => new Error('Invalid Inbox preference.');
export const issueKey = /^[a-zA-Z]\w*-\d+$/;

// Keep millisecond precision for changes in the same second. A snooze can cover newer activity
// without forgetting an earlier dismissal. Format: KEY-1:dismissed~until,KEY-2~until (base 36).
export function encodeTriage(entries: Triage, limit: number) {
	const text = Object.entries(entries).map(([key, { dismissedAt, snoozedUntil }]) =>
		key + (dismissedAt ? ':' + Date.parse(dismissedAt).toString(36) : '') +
		(snoozedUntil ? '~' + Date.parse(snoozedUntil).toString(36) : '')).join(',') || '-';
	if (text.length > limit) throw new Error(`Inbox is full (${limit} characters). Restore an item to make room.`);
	return text;
}

function timestamp(text: string) {
	const ms = parseInt(text, 36);
	const date = new Date(ms);
	if (!Number.isFinite(date.getTime()) || ms.toString(36) !== text) throw invalid();
	return date.toISOString();
}

// Only drop a dismissal once every event it covers has left Inbox, even for issues missing from this tab.
export function active({ dismissedAt, snoozedUntil }: InboxEntry, now: number) {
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

export function decodeTriage(text: string, limit: number): Triage {
	const entries: Triage = {};
	if (text === '-') return entries;
	if (text.length > limit) throw invalid();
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
