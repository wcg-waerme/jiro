import { decodeGroups } from './favorite-groups.ts';
import { decodeMarks, inboxChecks } from './inbox-settings.ts';
import { decodeTriage, INBOX_WINDOW_MS, issueKey } from './inbox-triage.ts';
import { validOptions } from './setting-checks.ts';
import { validSidebar } from './sidebar-preferences.ts';

export const PRIVATE_LIMIT = 65536;
const scopes = ['sidebar', 'favorites', 'inbox', 'triage', 'unread', 'read'] as const;
export type Preference = typeof scopes[number];
export const preferenceScope = (name: string | null) => scopes.find(scope => scope === name);

// Store one boundary per issue, never the events, titles, people or locally cached activity.
export type History = { since: number; through: Record<string, number> };
export function decodeHistory(text: string, now = Date.now()): History {
	const data = JSON.parse(text);
	const invalid = () => new Error('Invalid Inbox history.');
	const stamp = (value: unknown): value is number =>
		typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 8640000000000000;
	if (!data || !stamp(data.since) || !data.through || typeof data.through !== 'object' ||
		Array.isArray(data.through) || Object.keys(data).length !== 2) throw invalid();
	const through: Record<string, number> = {};
	for (const [key, at] of Object.entries(data.through)) {
		if (!issueKey.test(key) || !stamp(at)) throw invalid();
		if (at >= now - INBOX_WINDOW_MS && at > data.since) through[key] = at;
	}
	return { since: data.since, through };
}

export function validPreference(scope: Preference, value: unknown): value is string {
	if (typeof value !== 'string' || value.length > PRIVATE_LIMIT || new TextEncoder().encode(value).length > PRIVATE_LIMIT) return false;
	try {
		switch (scope) {
			case 'sidebar': return validSidebar(JSON.parse(value));
			case 'inbox': return validOptions(JSON.parse(value), inboxChecks);
			case 'favorites': return decodeGroups(value).every(g => !/[\x00-\x1f]/.test(g.name));
			case 'triage': decodeTriage(value, PRIVATE_LIMIT); return true;
			case 'unread': decodeMarks(value); return true;
			case 'read': decodeHistory(value); return true;
		}
	} catch {
		return false;
	}
}
