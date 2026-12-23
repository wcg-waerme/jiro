// Device-local clocks describe unsent work, never the acquisition date of a Jira profile.
export const reviewPeriod = 30 * 86_400_000;
type Age = { savedAt?: number; reviewedAt?: number };
const valid = (date: unknown, now: number): date is number =>
	typeof date === 'number' && Number.isSafeInteger(date) && date > 0 && date <= now;

export function needsReview(age: Age, now = Date.now()) {
	const last = age.reviewedAt ?? age.savedAt;
	return !valid(last, now) || now - last >= reviewPeriod;
}

export const draftPrefix = (site: string, account: string) => 'jiro.drafts.' + JSON.stringify([site, account]) + '.';
const clockKey = (key: string) => 'jiro.age.' + key;

function ageOf(key: string): Age {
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

export function keepDraft(site: string, account: string, slot: string) {
	const key = draftPrefix(site, account) + slot;
	if (localStorage.getItem(key) === null) return;
	localStorage.setItem(clockKey(key), JSON.stringify({ ...ageOf(key), reviewedAt: Date.now() }));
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

type ReviewItem = Age & { body: unknown; reviewRequired?: boolean; method?: string; path?: string; submission?: unknown };
export const unmarkedComment = (item: ReviewItem) =>
	item.method === 'POST' && !!item.path?.endsWith('/comment') && !item.submission;

export function replayNeedsReview(item: ReviewItem, now = Date.now()) {
	return !!item.reviewRequired || needsReview(item, now) || (!item.reviewedAt && (unmarkedComment(item) || referencesPeople(item.body)));
}
