import { expect, test } from 'bun:test';
import { needsReview, reviewPeriod, replayNeedsReview } from '#lib/modules/issue/model/work-review.ts';

test('review starts exactly at 30 days, preserves original age and treats missing clocks conservatively', () => {
	const savedAt = 1_700_000_000_000;
	const now = savedAt + reviewPeriod;
	expect(needsReview({ savedAt }, now - 1)).toBe(false);
	expect(needsReview({ savedAt }, now)).toBe(true);
	expect(needsReview({ savedAt, reviewedAt: now }, now + reviewPeriod - 1)).toBe(false);
	expect(needsReview({ savedAt, reviewedAt: now }, now + reviewPeriod)).toBe(true);
	for (const date of [undefined, 0, -1, NaN, now + 1]) expect(needsReview({ savedAt: date }, now)).toBe(true);
});

test('only structured references add a review before automatic OAuth replay', () => {
	const savedAt = Date.now();
	for (const body of [{ fields: { assignee: { accountId: 'member' } } },
		{ content: [{ type: 'mention', attrs: { id: 'member' } }] }, { reviewer: 'member' }]) {
		expect(replayNeedsReview({ body, savedAt })).toBe(true);
		expect(replayNeedsReview({ body, savedAt, reviewedAt: savedAt })).toBe(false);
	}
	expect(replayNeedsReview({ body: { text: 'mention @someone' }, savedAt })).toBe(false);
});
