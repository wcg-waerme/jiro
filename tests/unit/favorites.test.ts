import { expect, test } from 'bun:test';
import { alphabeticalGroups, changedFolder, decodeGroups, emptyGroups, encodeGroups, moved, orderedIds, reordered } from '#lib/modules/views/model/favorites.ts';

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
	expect(() => encodeGroups(changedFolder(groups, null, 'a'.repeat(4000)))).toThrow('4000');
	for (const text of ['{}', 'null', '[]', 'old format', '[["","search"]]', '[["","mine","mine"]]', '[["","i-../../login"]]', '[["","p-DEMO"],["Today","p-DEMO"]]', '[["","~b-1"]]', '[["","*","~b-1","!b-1"]]', '[[""],["Today","/"]]'])
		expect(() => decodeGroups(text)).toThrow();
});

test('manual order keeps hidden pins and respects Jira stars, new favorites and a reset', () => {
	const old = decodeGroups('[["","p-DEMO","!b-6","i-DEMO-1"],["Later","f-99","b-7"]]');
	const alpha = ['b-5', 'i-DEMO-1', 'p-DEMO', 'f-31'];
	expect(orderedIds(old[0], alpha)).toEqual(alpha);
	const order = ['f-31', 'b-5', 'p-DEMO', 'i-DEMO-1'];
	const manual = decodeGroups(encodeGroups(reordered(old, '', order)));
	expect(orderedIds(manual[0], alpha)).toEqual(order);
	expect(manual[0].ids).toContain('~b-5');
	expect(manual[0].ids).toContain('!b-6');
	expect(manual[1]).toEqual(old[1]);
	expect(orderedIds(manual[0], ['f-12', 'i-DEMO-1', 'p-DEMO'])).toEqual(['p-DEMO', 'i-DEMO-1', 'f-12']);
	expect(moved(manual, 'b-5', null, true)[0].ids).toContain('!b-5');
	expect(moved(manual, 'b-5', null, true)[0].ids).not.toContain('~b-5');
	expect(alphabeticalGroups(manual)).toEqual([{ name: '', ids: ['!b-6', 'p-DEMO', 'i-DEMO-1'] }, old[1]]);
});

test('folder order and its contents survive a rename, new pin and round trip', () => {
	const groups = decodeGroups('[[""],["Today","b-1","f-90","p-DEMO"],["Later"]]');
	const ordered = reordered(reordered(groups, null, ['Later', 'Today']), 'Today', ['p-DEMO', 'b-1']);
	const saved = decodeGroups(encodeGroups(moved(changedFolder(ordered, 'Today', 'Now'), 'i-DEMO-2', 'Now')));
	expect(saved.map((g) => g.name)).toEqual(['', 'Later', 'Now']);
	expect(saved[0].manualFolders).toBe(true);
	expect(saved[2]).toEqual({ name: 'Now', manual: true, ids: ['p-DEMO', 'f-90', 'b-1', 'i-DEMO-2'] });
	expect(() => reordered(groups, null, ['Today'])).toThrow();
	expect(() => reordered(groups, 'Today', ['b-1', 'b-1'])).toThrow();
});

test('a full legacy preference can grow without discarding its original entries', () => {
	const groups = changedFolder(emptyGroups(), null, 'x'.repeat(244));
	const original = encodeGroups(groups);
	expect(original.length).toBe(255);
	const larger = encodeGroups(reordered(groups, '', ['f-2', 'f-1']));
	expect(larger.length).toBeGreaterThan(255);
	expect(decodeGroups(larger)[1]).toEqual(groups[1]);
	expect(encodeGroups(groups)).toEqual(original);
});

test('the published size limit counts encoded IDs and order metadata, not visible view names', () => {
	const ids = Array.from({ length: 399 }, (_, i) => 'f-' + (10000 + i));
	const full = reordered(emptyGroups(), '', ids);
	expect(encodeGroups(full)).toHaveLength(4000);
	expect(() => encodeGroups(moved(full, 'i-ABC-123', ''))).toThrow('4012/4000');
	expect(encodeGroups(alphabeticalGroups(full))).toBe('[[""]]');
});

test('read-only stars can be placed, hidden and restored without becoming explicit pins', () => {
	const old = decodeGroups('[["","p-MINE"],["Today"]]');
	const ordered = reordered(old, '', ['p-OPS', 'p-MINE', 'b-5']);
	expect(ordered[0].ids).toEqual(['~p-OPS', 'p-MINE', '~b-5']);
	const folder = moved(moved(ordered, 'p-OPS', 'Today', true), 'b-5', 'Today', true);
	const saved = decodeGroups(encodeGroups(reordered(folder, 'Today', ['b-5', 'p-OPS'])));
	expect(saved[1].ids).toEqual(['~b-5', '~p-OPS']);
	expect(orderedIds(saved[1], ['p-OPS'])).toEqual(['p-OPS']);
	expect(changedFolder(alphabeticalGroups(saved), 'Today', null)).toEqual([{ name: '', ids: ['p-MINE'] }]);
	expect(moved(saved, 'p-MINE', 'Today', true)[1].ids).toContain('p-MINE');
	const hidden = moved(saved, 'p-OPS', null, true);
	expect(hidden[0].ids).toContain('!p-OPS');
	expect(moved(alphabeticalGroups(hidden), 'p-OPS', '', true)[0].ids).toEqual(['p-MINE']);
	for (const bad of ['[["","!p-OPS","p-OPS"]]', '[["","~p-OPS"]]', '[["","!i-OPS-1"]]', '[["","!p-../"]]'])
		expect(() => decodeGroups(bad)).toThrow();
});
