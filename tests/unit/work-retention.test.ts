import { expect, test } from 'bun:test';
import { me } from '#lib/modules/session/model/session.model.ts';
import { flush, queue } from '#lib/modules/issue/model/queue.model.ts';
import {
	decisionDue, draftPrefix, draftReview, draftsDue, keepDraft, needsReview,
	replayNeedsReview, reviewClock, trackDraft
} from '#lib/modules/issue/model/work-review.ts';

const day = 86_400_000;
const savedAt = 1_700_000_000_000;
const at = (days: number) => savedAt + days * day;

test('short reminders and retry approvals never move the mandatory 90-day decision', () => {
	let age = reviewClock({ savedAt }, null, at(30))!;
	expect(needsReview(age, at(60) - 1)).toBe(false);
	expect(needsReview(age, at(60))).toBe(true);
	age = reviewClock(age, null, at(60))!;
	age = reviewClock(age, null, at(89))!;
	const entry = { ...age, body: { text: 'Pending' } };
	expect(replayNeedsReview(entry, at(90) - 1)).toBe(false);
	expect(replayNeedsReview(entry, at(90))).toBe(true);
	expect(decisionDue(entry, at(90))).toBe('90-day review');
	expect(reviewClock(entry, null, at(90))).toBeNull();
	expect(reviewClock(entry, 'Unknown age', at(90))).toBeNull();
	const renewed = reviewClock(entry, '90-day review', at(90))!;
	expect(renewed).toEqual({ savedAt, reviewedAt: at(90), confirmedAt: at(90) });
	expect(replayNeedsReview({ ...entry, ...renewed }, at(90))).toBe(false);
	expect(replayNeedsReview({ ...entry, ...renewed, reviewRequired: true }, at(90))).toBe(true);
	expect(needsReview(renewed, at(120))).toBe(true);
	expect(decisionDue(renewed, at(180) - 1)).toBeNull();
	expect(decisionDue(renewed, at(180))).toBe('90-day review');
});

test('an undated change needs a decision immediately and never acquires an invented save date', () => {
	const entry = { reviewedAt: savedAt, body: { text: 'Legacy change' } };
	for (const date of [undefined, 0, NaN, at(2)]) {
		expect(decisionDue({ ...entry, savedAt: date }, at(1))).toBe('Unknown age');
	}
	expect(replayNeedsReview(entry, at(1))).toBe(true);
	expect(reviewClock(entry, null, at(1))).toBeNull();
	const renewed = reviewClock(entry, 'Unknown age', at(1))!;
	expect(renewed).not.toHaveProperty('savedAt');
	expect(replayNeedsReview({ ...entry, ...renewed }, at(1))).toBe(false);
	const reminder = reviewClock(renewed, null, at(31))!;
	expect(decisionDue(reminder, at(91))).toBe('90-day review');
});

test('a queued comment cannot pass the 90-day boundary during an asynchronous permission check', async () => {
	const old = { fetch, me: me.get(), queue: queue.get(), now: Date.now };
	// Move forward through the deadline without rewinding the shared Jira rate-limit clock.
	const savedAt = Date.now() - 89 * day;
	const at = (days: number) => savedAt + days * day;
	const key = 'DEMO-1';
	const item = {
		key, savedAt, reviewedAt: at(89), label: 'Comment', method: 'POST',
		path: 'api/3/issue/DEMO-1/comment', body: { body: 'Private draft' },
		submission: { id: 'one', author: 'me', known: [], attempted: false }
	};
	const requests: string[] = [];
	try {
		me.set({ oauth: true, sessionId: 'owner', site: 'https://example.test', kind: 'cloud', user: { id: 'me', name: 'Owner' } });
		queue.set([item]);
		Date.now = () => at(90) - 1;
		globalThis.fetch = (async (url: string) => {
			requests.push(url);
			Date.now = () => at(90);
			return Response.json({ key, fields: { project: { key: 'DEMO', projectTypeKey: 'software' } } });
		}) as typeof fetch;
		await flush();
		expect(requests).toHaveLength(1);
		expect(requests[0]).toEndWith('issue/DEMO-1?fields=project');
		expect(queue.get()).toEqual([item]);
		expect(item.submission.attempted).toBe(false);
		expect(replayNeedsReview(item)).toBe(true);
	} finally {
		Date.now = old.now;
		globalThis.fetch = old.fetch;
		me.set(old.me);
		queue.set(old.queue);
	}
});

test('draft review checks the same owner, content, clock and deadline without removing work', () => {
	const existing = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
	const values: Record<string, string> = {};
	Object.defineProperties(values, {
		getItem: { value: (key: string) => values[key] ?? null },
		setItem: { value: (key: string, value: string) => { values[key] = value; } }
	});
	Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: values });
	try {
		const site = 'https://example.test';
		const slot = 'DEMO-1:jsm:internal';
		const key = draftPrefix(site, 'me') + slot;
		const clock = 'jiro.age.' + key;
		const other = draftPrefix(site, 'other') + slot;
		values[key] = values[other] = JSON.stringify('Note');
		const unknown = draftReview(site, 'me', slot);
		expect(unknown.decision).toBe('Unknown age');
		expect(keepDraft(site, 'other', unknown)).toBe(false);
		expect(keepDraft(site, 'me', unknown)).toBe(true);
		expect(draftsDue(site, 'me')).toEqual([]);
		expect(draftsDue(site, 'other')).toEqual([slot]);
		expect(JSON.parse(values[clock])).not.toHaveProperty('savedAt');
		values[clock] = JSON.stringify({ savedAt });
		const before = draftReview(site, 'me', slot, at(89));
		expect(before.days).toBe(1);
		expect(keepDraft(site, 'me', before)).toBe(false);
		const due = draftReview(site, 'me', slot);
		expect(due.decision).toBe('90-day review');
		values[key] = JSON.stringify('Updated');
		expect(keepDraft(site, 'me', due)).toBe(false);
		const current = draftReview(site, 'me', slot);
		expect(keepDraft(site, 'me', current)).toBe(true);
		expect(keepDraft(site, 'me', current)).toBe(false);
		expect(draftsDue(site, 'me')).toEqual([]);
		values[key] = JSON.stringify('Edited');
		trackDraft(key, false, false);
		expect(draftsDue(site, 'me')).toEqual([slot]);
		expect(values[key]).toBe(JSON.stringify('Edited'));
		expect(values[other]).toBe(JSON.stringify('Note'));
	} finally {
		if (existing) Object.defineProperty(globalThis, 'localStorage', existing);
		else Reflect.deleteProperty(globalThis, 'localStorage');
	}
});
