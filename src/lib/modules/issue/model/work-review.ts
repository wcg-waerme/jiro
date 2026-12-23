import { draftPrefix } from '#lib/shared/db/work-data.ts';
// Device-local clocks describe unsent work, never the acquisition date of a Jira profile.
const day = 86_400_000;
export const reviewPeriod = 30 * day;
const decisionPeriod = 90 * day;
// reviewedAt can be a reminder deferral. Only an explicit decision renews the longer clock.
export type WorkAge = { savedAt?: number; reviewedAt?: number; confirmedAt?: number };
export type Decision = 'Unknown age' | '90-day review' | null;
const valid = (date: unknown, now: number): date is number =>
	typeof date === 'number' && Number.isSafeInteger(date) && date > 0 && date <= now;

export function decisionDue(age: WorkAge, now = Date.now()): Decision {
	const start = age.confirmedAt ?? age.savedAt;
	if (!valid(start, now)) return 'Unknown age';
	return now - start >= decisionPeriod ? '90-day review' : null;
}

export function needsReview(age: WorkAge, now = Date.now()) {
	const last = age.reviewedAt ?? age.savedAt;
	return !!decisionDue(age, now) || !valid(last, now) || now - last >= reviewPeriod;
}

// Recompute at the point of action. A short reminder or an earlier retry button
// cannot silently count as a decision if the deadline passed during verification.
export function reviewClock(age: WorkAge, decision: Decision, now = Date.now()): WorkAge | null {
	if (decision !== decisionDue(age, now)) return null;
	return {
		...(age.savedAt !== undefined && { savedAt: age.savedAt }),
		reviewedAt: now,
		...(decision || age.confirmedAt !== undefined ? { confirmedAt: decision ? now : age.confirmedAt } : {})
	};
}

export { draftPrefix };
const clockKey = (key: string) => 'jiro.age.' + key;

function ageOf(key: string): WorkAge {
	try {
		const value = JSON.parse(localStorage.getItem(clockKey(key)) ?? '{}');
		if (value && typeof value === 'object') return value;
	} catch {}
	return {};
}

// Keep the old draft format readable on rollback. Missing metadata always requires review.
export function trackDraft(key: string, created: boolean, cleared: boolean) {
	if (typeof localStorage === 'undefined') return;
	try {
		if (cleared) localStorage.removeItem(clockKey(key));
		else if (created) localStorage.setItem(clockKey(key), JSON.stringify({ savedAt: Date.now() }));
		else {
			const age = ageOf(key);
			if (age.reviewedAt) localStorage.setItem(clockKey(key), JSON.stringify({ savedAt: age.savedAt }));
		}
	} catch { /* Storage pressure must never discard the draft. */ }
}

export function draftsDue(site: string, account: string, now = Date.now()) {
	const prefix = draftPrefix(site, account);
	return Object.keys(localStorage).filter(key => {
		if (!key.startsWith(prefix)) return false;
		const age = ageOf(key);
		if (needsReview(age, now)) return true;
		if (age.reviewedAt) return false;
		try {
			const draft = JSON.parse(localStorage.getItem(key) ?? 'null');
			if (typeof draft === 'string') return false;
			return draft?.type !== 'doc' || referencesPeople(draft);
		} catch { return true; }
	})
		.map(key => key.slice(prefix.length));
}

// Read the content only for the owner in the verified review panel.
export function draftReview(site: string, account: string, slot: string, now = Date.now()) {
	const key = draftPrefix(site, account) + slot;
	const age = ageOf(key);
	const decision = decisionDue(age, now);
	const deadline = (age.confirmedAt ?? age.savedAt ?? now) + decisionPeriod;
	const days = decision ? 0 : Math.min(30, Math.ceil((deadline - now) / day));
	return { key, slot, decision, days, raw: localStorage.getItem(key), clock: localStorage.getItem(clockKey(key)) };
}

export function keepDraft(site: string, account: string, expected: ReturnType<typeof draftReview>) {
	const key = draftPrefix(site, account) + expected.slot;
	if (expected.key !== key || expected.raw === null || localStorage.getItem(key) !== expected.raw ||
		localStorage.getItem(clockKey(key)) !== expected.clock) return false;
	const next = reviewClock(ageOf(key), expected.decision);
	if (!next) return false;
	localStorage.setItem(clockKey(key), JSON.stringify(next));
	return true;
}

// Only inspect the existing local payload. Avoid creating a second directory or
// trying to infer identities from free text. This is a review cue, not a census.
export function referencesPeople(body: unknown): boolean {
	const work: unknown[] = [body];
	while (work.length) {
		const part = work.pop();
		if (!part || typeof part !== 'object') continue;
		if ('type' in part && part.type === 'mention') return true;
		for (const [key, value] of Object.entries(part)) {
			if (value && /^(accountIds?|assignee|reporter|reviewers?|watchers?|requestParticipants?|approvers?|raiseOnBehalfOf)$/i.test(key)) return true;
			if (value && typeof value === 'object') work.push(value);
		}
	}
	return false;
}

type ReviewItem = WorkAge & { body: unknown; reviewRequired?: boolean; method?: string; path?: string; submission?: unknown };
export const unmarkedComment = (item: ReviewItem) =>
	item.method === 'POST' && !!item.path?.endsWith('/comment') && !item.submission;

export function replayNeedsReview(item: ReviewItem, now = Date.now(), oauth = true) {
	return !!item.reviewRequired || needsReview(item, now) || (oauth && !item.reviewedAt && (unmarkedComment(item) || referencesPeople(item.body)));
}
