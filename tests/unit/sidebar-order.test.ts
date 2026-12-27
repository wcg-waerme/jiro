import { expect, test } from 'bun:test';
import type { View } from '#lib/shared/jira/api.ts';
import { validSidebar } from '#lib/shared/jira/sidebar-preferences.ts';
import { me } from '#lib/modules/session/model/session.model.ts';
import {
	loadPersonalSettings, moveDestination, resetSectionOrder, setSidebarSort, settingsStatus, sidebarSettings
} from '#lib/modules/views/model/personal-settings.model.ts';
import { byActivity, movedOrder } from '#lib/modules/views/model/sidebar.ts';

test('the sidebar accepts old settings and distinct IDs for each section, never names, queries or unknown fields', () => {
	expect(validSidebar({ Favorites: 'name', Views: 'changed', recent: ['mine', 'p-DEMO'] })).toBe(true);
	expect(validSidebar({ Views: 'personal', ViewsOrder: ['f-1'], BoardsOrder: ['b-2'], SpacesOrder: ['p-OPS'] })).toBe(true);
	for (const settings of [null, [], 1, { Views: 'unknown' }, { ViewsOrder: 'f-1' }, { FavoritesOrder: [] },
		{ BoardsOrder: ['f-12'] }, { SpacesOrder: ['p-OPS', 'p-OPS'] }, { ViewsOrder: ['f-1', 'query = DEMO'] },
		{ SpacesOrder: ['p-OPS?name=Alice'] }, { BoardsOrder: [7] }, { ViewsOrder: ['i-OPS-23'] }]) {
		expect(validSidebar(settings)).toBe(false);
	}
});

test('hidden and missing destinations keep their slots while a move replays against newer relative order', () => {
	const saved = ['b-3', 'b-5', 'b-1', 'b-2', 'b-4'];
	const visible = ['b-1', 'b-2', 'b-3', 'b-4'];
	// The other device already put b-3 first and revealed b-5. This device moved b-4 before b-2.
	expect(movedOrder(saved, true, visible, 3, 1)).toEqual(['b-3', 'b-5', 'b-1', 'b-4', 'b-2']);
	expect(movedOrder(saved, false, visible, 0, 3)).toEqual(['b-2', 'b-5', 'b-3', 'b-4', 'b-1']);
	expect(movedOrder([], true, visible, 1, 0)).toEqual(['b-2', 'b-1', 'b-3', 'b-4']);
});

test('new destinations follow saved items alphabetically and other sorts ignore saved ranks', () => {
	const views = ['f-1', 'f-4', 'f-3', 'f-2'].map((id) => ({ id, name: id, jql: '' } as View));
	const sort = (order: 'personal' | 'name' | 'used' | 'changed') => {
		const compare = byActivity(order, ['f-2'], new Map([['f-3', 10]]), ['f-9', 'f-4', 'f-2']);
		return views.toSorted(compare.view).map(v => v.id);
	};
	expect(sort('personal')).toEqual(['f-4', 'f-2', 'f-1', 'f-3']);
	expect(sort('name')).toEqual(['f-1', 'f-2', 'f-3', 'f-4']);
	expect(sort('changed')[0]).toBe('f-3');
	expect(sort('used')[0]).toBe('f-2');
});

test('manual moves sync per section and preserve unrelated edits, hidden destinations and favorites order', async () => {
	const original = { fetch, me: me.get() };
	const account = { site: 'https://demo.invalid', user: { id: '1', name: 'User' }, sessionId: 'original', kind: 'cloud' } as const;
	const key = 'jiro.settings.v1';
	let remote = { Favorites: 'used', Boards: 'personal', BoardsOrder: ['b-1', 'b-2', 'b-3'] };
	const writes: string[] = [];
	async function settled() {
		if (settingsStatus.get().busy && !settingsStatus.get().failure) {
			await new Promise<void>((done) => {
				const stop = settingsStatus.listen(({ busy, failure }) => {
					if (busy && !failure) return;
					stop();
					done();
				});
			});
		}
		expect(settingsStatus.get().failure).toBeUndefined();
	}
	try {
		me.set(account);
		globalThis.fetch = (async (url: string, init: RequestInit) => {
			const name = new URL(url, account.site).searchParams.get('key')!;
			if (name !== key) return new Response(null, { status: 404 });
			if (init.method === 'GET') return Response.json(remote);
			expect(init.method).toBe('PUT');
			writes.push(String(init.body));
			remote = JSON.parse(String(init.body));
			return new Response(null, { status: 204 });
		}) as typeof fetch;
		await loadPersonalSettings();
		remote.Favorites = 'name';
		moveDestination('Views', ['f-7', 'p-OPS'], 0, 1);
		moveDestination('Boards', ['b-1', 'b-3'], 0, 0);
		expect(settingsStatus.get().busy).toBe(false);
		moveDestination('Views', ['f-7', 'f-9'], 0, 1);
		moveDestination('Boards', ['b-1', 'b-3'], 1, 0);
		moveDestination('Spaces', ['p-OPS', 'p-TEAM'], 1, 0);
		expect(sidebarSettings.get().SpacesOrder).toEqual(['p-TEAM', 'p-OPS']);
		await settled();
		expect(writes).toHaveLength(1);
		expect(remote).toEqual({
			Favorites: 'name', Views: 'personal', ViewsOrder: ['f-9', 'f-7'],
			Boards: 'personal', BoardsOrder: ['b-3', 'b-2', 'b-1'], Spaces: 'personal', SpacesOrder: ['p-TEAM', 'p-OPS']
		});
		setSidebarSort('Views', 'changed');
		resetSectionOrder('Spaces');
		await settled();
		me.set(null);
		expect(sidebarSettings.get()).toEqual({});
		me.set(account);
		await loadPersonalSettings();
		expect(sidebarSettings.get()).toEqual({
			Favorites: 'name', Views: 'changed', ViewsOrder: ['f-9', 'f-7'],
			Boards: 'personal', BoardsOrder: ['b-3', 'b-2', 'b-1'], Spaces: 'personal'
		});
	} finally {
		globalThis.fetch = original.fetch;
		me.set(original.me);
	}
});
