import { afterEach, expect, test } from 'bun:test';
import { me } from '#lib/modules/session/model/session.model.ts';
import {
	chosenFacets, chosenPeople, displayDrafts, personalLayouts, publication,
	choose, loadDisplay, restoreStatusChoices, reviewLatest, setDisplay, statusFacet
} from '#lib/modules/views/model/display.model.ts';
import { settingsStatus } from '#lib/modules/views/model/personal-setting.ts';
import { teamCatalog } from '#lib/modules/views/model/team-views.ts';

const original = me.get();
const login = { site: 'https://views.invalid', kind: 'cloud', user: { id: 'guest', name: 'Guest' }, sessionId: 'original', oauth: true } as const;
afterEach(() => {
	me.set(original);
	personalLayouts.set({});
});

test('only an explicit layout-only save can leave a restricted filter behind', () => {
	const defaults = { facets: ['c:Done'] };
	const mixed = { revision: 'v1', patch: { group: 'reporter' as const, facets: ['s:2', 'l:Upcoming'] } };
	expect(publication(mixed, defaults, true)).toEqual({ all: undefined, layout: { group: 'reporter' }, named: true });
	expect(publication(mixed, defaults, false).all).toEqual(mixed.patch);
	expect(publication({ ...mixed, patch: { facets: mixed.patch.facets } }, defaults, true).layout).toBeUndefined();
	for (const privateChoice of [{ people: ['person'] }, { facets: ['v:person'] }, { facets: ['r:person'] }]) {
		const options = publication({ revision: 'v1', patch: { mode: 'board', ...privateChoice } }, defaults, false);
		expect(options.all).toBeUndefined();
		expect(options.layout).toEqual({ mode: 'board' });
	}
	expect(defaults).toEqual({ facets: ['c:Done'] });
});

test('preflight considers inherited values and the size of the whole publication', () => {
	const change = { revision: null, patch: { mode: 'board' as const } };
	expect(publication(change, { facets: ['l:legacy'] }, true).all).toBeUndefined();
	const facets = Array.from({ length: 16 }, (_, n) => 't:' + n.toString().padStart(2, '0') + 'x'.repeat(248));
	expect(publication(change, { facets }, false).all).toBeUndefined();
	const clear = { revision: 'v2', patch: { facets: [] } };
	expect(publication(clear, { facets: ['s:42'] }, true).all).toEqual(clear.patch);
});

test('status IDs work in a minimized view while an existing selection always remains removable', () => {
	const status = { id: 'In Development', statusId: '2' };
	expect(statusFacet(status, [], true)).toBe('s:2');
	expect(statusFacet(status, ['s:In Development'], true)).toBe('s:In Development');
	expect(statusFacet(status, [], false)).toBe('s:In Development');
	expect(statusFacet(status, ['s:2'], false)).toBe('s:2');
});

test('reviewing the latest defaults preserves edits and cannot revive an old draft', () => {
	me.set(login);
	const id = 'f-76';
	setDisplay(id, { group: 'team' });
	const original = displayDrafts.get()[id];
	teamCatalog.set({ [id]: { id, name: 'Shared', jql: 'project = DEMO', owner: true, favourite: false, revision: 'v2' } });
	reviewLatest(id, original);
	expect(displayDrafts.get()[id]).toEqual({ revision: 'v2', patch: { group: 'team' } });
	setDisplay(id, { mode: 'list' });
	reviewLatest(id, original);
	expect(displayDrafts.get()[id].patch).toEqual({ group: 'team', mode: 'list' });
	me.set({ ...login, sessionId: 'replacement' });
	reviewLatest(id, original);
	expect(displayDrafts.get()).toEqual({});
});

test('the first people edit keeps restored statuses unless another device already set filters', async () => {
	const originalFetch = fetch;
	let value = '{}';
	globalThis.fetch = (async (_url, init) => {
		if (init?.method !== 'PUT') return new Response(value);
		value = String(init.body);
		return new Response(null, { status: 204 });
	}) as typeof fetch;
	try {
		for (const alreadySaved of [false, true]) {
			me.set({ ...login, sessionId: 'old-' + alreadySaved });
			value = alreadySaved ? '{"facets":["c:Done"]}' : '{"mode":"board"}';
			restoreStatusChoices({ mine: ['s:42'] });
			expect(chosenFacets.get().mine).toEqual(['s:42']);
			choose('mine', ['ann']);
			expect(chosenFacets.get().mine).toEqual(['s:42']);
			for (let n = 0; n < 50 && settingsStatus.get().busy; n++) await Bun.sleep(1);
			expect(settingsStatus.get().busy).toBe(false);
			me.set({ ...login, sessionId: 'next' });
			await loadDisplay('mine');
			expect(chosenFacets.get().mine).toEqual([alreadySaved ? 'c:Done' : 's:42']);
			expect(chosenPeople.get().mine).toEqual(['ann']);
		}
	} finally {
		restoreStatusChoices({});
		globalThis.fetch = originalFetch;
	}
});

test('personal quick filters are scoped to OAuth and the exact view, never to search', () => {
	me.set(login);
	const filters = { people: ['ann'], facets: ['c:Done', 'l:Private'] };
	const views = ['mine', 'reported', 'recent', 'p-DEMO', 'b-33', 'r-77'];
	personalLayouts.set(Object.fromEntries([...views, 'search', 'mine~rules'].map(id => [id, filters])));
	for (const id of views) {
		expect(chosenPeople.get()[id]).toEqual(filters.people);
		expect(chosenFacets.get()[id]).toEqual(filters.facets);
	}
	expect(chosenPeople.get().search).toBeUndefined();
	expect(chosenFacets.get()['mine~rules']).toBeUndefined();
	me.set({ ...login, oauth: false });
	expect(chosenPeople.get().mine).toBeUndefined();
	expect(chosenFacets.get().mine).toBeUndefined();
});
