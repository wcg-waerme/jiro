import { expect, test } from 'bun:test';
import { changedFolder, decodeGroups, emptyGroups, encodeGroups, moved } from '#lib/modules/views/model/favorites.ts';

test('removing a folder releases the pins and leaves the Jira filter star to Jira', () => {
	const groups = changedFolder(emptyGroups(), null, 'Today');
	const mixed = ['mine', 'p-DEMO', 'b-7', 'i-DEMO-1', 'f-31'].reduce((g, id) => moved(g, id, 'Today'), groups);
	const renamed = changedFolder(mixed, 'Today', 'Weekly');
	const restored = decodeGroups(encodeGroups(renamed));
	expect(restored).toEqual(renamed);
	expect(changedFolder(restored, 'Weekly', null)).toEqual([{ name: '', ids: ['mine', 'p-DEMO', 'b-7', 'i-DEMO-1'] }]);
	expect(moved(restored, 'b-7', null, true)[0].ids).toEqual(['!b-7']);
});

test('favorites reject invalid, duplicate, oversized and unsafe preferences before writing', () => {
	const groups = changedFolder(emptyGroups(), null, 'Today');
	expect(() => changedFolder(groups, null, 'today')).toThrow('already exists');
	expect(() => moved(groups, 'mine', 'Missing')).toThrow('no longer exists');
	expect(() => encodeGroups(changedFolder(groups, null, 'a'.repeat(255)))).toThrow('255');
	for (const text of ['{}', 'null', '[]', 'old format', '[["","search"]]', '[["","mine","mine"]]', '[["","i-../../login"]]', '[["","p-DEMO"],["Today","p-DEMO"]]'])
		expect(() => decodeGroups(text)).toThrow();
});
