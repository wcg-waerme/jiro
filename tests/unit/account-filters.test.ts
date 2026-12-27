import { afterEach, expect, test } from 'bun:test';
import { me } from '#lib/modules/session/model/session.model.ts';
import { kept } from '#lib/shared/helpers/ui.ts';
import { choose, chosenPeople, chosenFacets, setFacets } from '#lib/modules/views/model/display.model.ts';
import { hideBoards, hiddenHere } from '#lib/modules/views/model/navigation.model.ts';

const original = me.get();
const first = { site: 'https://one.invalid', kind: 'cloud', user: { id: 'one', name: 'One' }, sessionId: 'first' } as const;
const facets = ['r:reporter', 'v:reviewer', 'l:label', 'm:team'];
afterEach(() => me.set(original));

test('local filters ignore unowned values and follow site, account and view separately', () => {
	const legacy = kept<Record<string, string[]>>('people', {});
	legacy.set({ mine: ['unknown'] });
	me.set(first);
	expect(chosenPeople.get().mine).toBeUndefined();
	choose('mine', ['assignee']);
	setFacets('search', facets);
	hideBoards(['b-123']);
	expect(chosenPeople.get().search).toBeUndefined();
	expect(chosenFacets.get().mine).toBeUndefined();
	for (const other of [null, { ...first, site: 'https://two.invalid' }, { ...first, user: { id: 'two', name: 'Two' } }]) {
		me.set(other);
		expect(chosenPeople.get()).toEqual({});
		expect(chosenFacets.get()).toEqual({});
		expect(hiddenHere()).toEqual([]);
	}
	me.set(first);
	expect(chosenPeople.get().mine).toEqual(['assignee']);
	expect(chosenFacets.get().search).toEqual(facets);
	expect(hiddenHere()).toEqual(['b-123']);
	legacy.set({});
});

test('OAuth local choices survive profile updates but never pass to the next session or token profile', () => {
	const login = { ...first, oauth: true, sessionId: 'oauth' } as const;
	me.set(login);
	expect(chosenPeople.get()).toEqual({});
	choose('mine', ['selected']);
	setFacets('mine', facets);
	me.set({ ...login, user: { ...login.user, name: 'New name' } });
	expect(chosenPeople.get().mine).toEqual(['selected']);
	expect(chosenFacets.get().mine).toEqual(facets);
	me.set({ ...login, sessionId: 'next' });
	expect(chosenPeople.get()).toEqual({});
	expect(chosenFacets.get()).toEqual({});
	me.set(first);
	expect(chosenPeople.get().mine).not.toEqual(['selected']);
});
