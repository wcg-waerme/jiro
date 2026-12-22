import { expect, test } from '@playwright/test';
import { fakeJira, signIn } from './jira.ts';

test('Favorites: a Jira filter stays saved after its star is removed, also after a reload', async ({ page }) => {
	const jira = await fakeJira(page);
	jira.filters = [{ id: '81', name: 'Exports', jql: 'project = DEMO' }];
	jira.favoriteFilters.add('81');
	await signIn(page);
	const favorites = page.getByRole('region', { name: 'Favorites' });
	const filters = page.getByRole('region', { name: 'Views', exact: true });
	await favorites.getByRole('button', { name: 'Exports' }).click({ button: 'right' });
	await page.getByRole('option', { name: 'Remove from Favorites' }).click();
	await expect(favorites.getByRole('button', { name: 'Exports' })).toHaveCount(0);
	expect(jira.favoriteFilters.size).toBe(0);
	expect(jira.filters).toHaveLength(1);
	await page.reload();
	const saved = filters.getByRole('button', { name: 'Exports' });
	await saved.click();
	await expect(page.getByRole('heading', { name: 'Exports' })).toBeVisible();
	await saved.click({ button: 'right' });
	await page.getByRole('option', { name: 'Add to Favorites' }).click();
	await expect(favorites.getByRole('button', { name: 'Exports' })).toBeVisible();
	expect(jira.favoriteFilters.has('81')).toBe(true);
	expect(jira.writes.filter((w) => w.path.includes('filter')).map((w) => w.method + ' ' + w.path)).toEqual([
		'DELETE api/2/filter/81/favourite', 'PUT api/2/filter/81/favourite'
	]);
});

test('an unstarred shared filter survives discovery until Jira revokes access', async ({ page }) => {
	const jira = await fakeJira(page);
	const f = { id: '357', name: 'Shared exports', jql: 'project = DEMO' };
	let allowed = true;
	await page.route('**/api/2/filter/search?*', (route) => route.fulfill({ json: { values: [f] } }));
	await page.route('**/api/2/filter/357?*', (route) => route.fulfill(allowed ? { json: f } : { status: 403, json: {} }));
	await signIn(page);
	await page.keyboard.press('ControlOrMeta+k');
	await page.getByPlaceholder('Search issues, views, actions…').fill('Shared exports');
	await page.getByRole('option', { name: /Shared exports/ }).click();
	const name = page.getByRole('heading', { name: f.name });
	await expect(name).toBeVisible();
	const refresh = async () => {
		const checked = page.waitForResponse((response) => response.url().includes('/filter/357?'));
		await page.reload();
		await checked;
	};
	await refresh();
	await expect(name).toBeVisible();
	await expect(page.getByRole('region', { name: 'Views', exact: true }).getByRole('button', { name: f.name })).toBeVisible();
	await page.getByRole('button', { name: 'Edit view query' }).click();
	await expect(page.getByRole('searchbox', { name: 'View query' })).toHaveValue(f.jql);
	allowed = false;
	await refresh();
	await expect(page.getByRole('heading', { name: 'View unavailable' })).toBeVisible();
	await expect(page.locator('main [data-key]')).toHaveCount(0);
	expect(jira.writes).toEqual([]);
});

test('Favorites: alphabetical views, drag, keyboard actions and a single selected copy after reload', async ({ page }) => {
	const jira = await fakeJira(page);
	jira.filters = [{ id: '7', name: 'Zulu', jql: 'project = DEMO' }, { id: '8', name: 'Alpha', jql: 'project = DEMO' }];
	jira.favoriteFilters = new Set(['7', '8']);
	await signIn(page);
	const nav = page.getByRole('navigation', { name: 'Sidebar' });
	const favorites = nav.getByRole('region', { name: 'Favorites' });
	const views = nav.getByRole('region', { name: 'Views', exact: true });
	const pins = favorites.getByRole('button', { name: /^(Alpha|Zulu)$/ });
	await expect(views.getByRole('button', { name: /^(Alpha|Zulu)$/ })).toHaveText(['Alpha', 'Zulu']);
	await expect(pins).toHaveText(['Alpha', 'Zulu']);
	await favorites.getByRole('button', { name: 'Reorder Zulu' }).dragTo(pins.first());
	await expect(pins).toHaveText(['Zulu', 'Alpha']);
	await page.reload();
	await expect(pins).toHaveText(['Zulu', 'Alpha']);
	await views.getByRole('button', { name: 'Alpha' }).click();
	await expect(pins.last()).toHaveAttribute('aria-current', 'page');
	await expect(nav.locator('[aria-current="page"]')).toHaveCount(1);
	await favorites.getByRole('button', { name: 'Favorites', exact: true }).click();
	await expect(views.getByRole('button', { name: 'Alpha' })).toHaveAttribute('aria-current', 'page');
	await favorites.getByRole('button', { name: 'Favorites', exact: true }).click();
	await favorites.getByRole('button', { name: 'Reorder Alpha' }).press('Enter');
	await page.getByRole('option', { name: 'Move up' }).click();
	await expect(pins).toHaveText(['Alpha', 'Zulu']);
	await favorites.getByRole('button', { name: 'Favorites', exact: true }).click({ button: 'right' });
	page.once('dialog', (dialog) => dialog.accept());
	await page.getByRole('option', { name: 'Reset personal order…' }).click();
	await expect.poll(() => jira.favoritePreferences.get('demo.atlassian.net')).toBe('[[""]]');
	await expect(pins).toHaveText(['Alpha', 'Zulu']);
	expect(jira.favoriteFilters.size).toBe(2);
});

test('Favorites: another tab’s new folder is preserved when a drag uses a stale list', async ({ page }) => {
	const jira = await fakeJira(page);
	jira.favoritePreferences.set('demo.atlassian.net', '[["","mine","reported"]]');
	await signIn(page);
	const nav = page.getByRole('navigation', { name: 'Sidebar' });
	const favorites = nav.getByRole('region', { name: 'Favorites' });
	const grip = favorites.getByRole('button', { name: 'Reorder My issues' });
	await expect(grip).toBeVisible();
	const latest = '[["","mine","reported"],["New folder elsewhere"]]';
	jira.favoritePreferences.set('demo.atlassian.net', latest);
	await grip.dragTo(favorites.getByRole('button', { name: 'Reported by me', exact: true }));
	await expect(nav.getByRole('alert')).toContainText('changed elsewhere');
	await expect(favorites.getByRole('button', { name: 'New folder elsewhere' })).toBeVisible();
	expect(jira.favoritePreferences.get('demo.atlassian.net')).toBe(latest);
	await favorites.getByRole('button', { name: 'My issues', exact: true }).click({ button: 'right' });
	await page.getByRole('option', { name: 'Remove from Favorites' }).click();
	await expect(favorites.getByRole('button', { name: 'My issues', exact: true })).toHaveCount(0);
	await expect(nav.getByRole('group', { name: 'My issues', exact: true }).getByRole('button', { name: 'More actions' })).toHaveCount(0);
});

test('Favorites: a personal folder and a space reload from Jira, and a refused change leaves both intact', async ({ page }) => {
	const jira = await fakeJira(page);
	await signIn(page);
	const nav = page.getByRole('navigation', { name: 'Sidebar' });
	const favorites = nav.getByRole('region', { name: 'Favorites' });
	await nav.getByRole('button', { name: 'New folder' }).click();
	const name = page.getByRole('textbox', { name: 'Folder name' });
	await name.fill('Today');
	await name.press('Enter');
	const folder = favorites.getByRole('button', { name: 'Today' });
	await expect(folder).toBeVisible();
	await nav.getByRole('button', { name: 'Demo project', exact: true }).click({ button: 'right' });
	await page.getByRole('option', { name: 'Add to Favorites' }).click();
	const pinned = favorites.getByRole('button', { name: 'Demo project', exact: true });
	await pinned.click({ button: 'right' });
	await page.getByRole('option', { name: 'Move to Today' }).click();
	await expect.poll(() => jira.favoritePreferences.get('demo.atlassian.net')).toBe('[[""],["Today","p-DEMO"]]');
	await page.reload();
	await expect(pinned).toBeVisible();
	await folder.click();
	await expect(pinned).toHaveCount(0);
	await folder.click();
	jira.refuse = { status: 403, body: {} };
	await pinned.click({ button: 'right' });
	await page.getByRole('option', { name: 'Remove from Favorites' }).click();
	await expect(nav.getByRole('alert')).toContainText('403');
	await expect(pinned).toBeVisible();
	jira.refuse = null;
	await folder.click({ button: 'right' });
	await page.getByRole('option', { name: 'Remove folder, keep favorites' }).click();
	await expect(folder).toHaveCount(0);
	await expect(pinned).toBeVisible();
});

test('Favorites: a cold start shows cached pins, folders and hidden stars before Jira answers', async ({ page }) => {
	const jira = await fakeJira(page);
	jira.scrum = true;
	const host = 'demo.atlassian.net';
	jira.favoritePreferences.set(host, '[[""],["Today","p-OPS","b-7"]]');
	await page.route('**/api/2/project/search?*', (route) => route.fulfill({ json: { isLast: true, values: [
		{ key: 'OPS', name: 'Operations' }, { key: 'DESK', name: 'Help desk', favourite: true }
	] } }));
	await signIn(page);
	const favorites = page.getByRole('region', { name: 'Favorites' });
	const pin = (name: string) => favorites.getByRole('button', { name, exact: true });
	await expect(pin('DEMO board')).toBeEnabled();
	await pin('Help desk').click({ button: 'right' });
	await page.getByRole('option', { name: 'Hide from Jiro Favorites' }).click();
	await expect(pin('Help desk')).toHaveCount(0);

	// Another device removes the folder and restores Jira stars. Only the refresh may change the sidebar.
	jira.favoritePreferences.set(host, '[[""]]');
	const release = Promise.withResolvers<void>();
	await page.route('**/api/3/mypreferences?key=jiro.favorites.v1', async (route) => {
		await release.promise;
		await route.fallback();
	});
	try {
		await page.reload();
		await expect(pin('Today')).toBeVisible();
		await expect(pin('Operations')).toBeEnabled();
		await expect(pin('DEMO board')).toBeEnabled();
		await expect(pin('Help desk')).toHaveCount(0);
	} finally {
		release.resolve();
	}
	await expect(pin('Help desk')).toBeEnabled();
	await expect(pin('Today')).toHaveCount(0);
	jira.offline = true;
	await page.reload();
	await expect(pin('Help desk')).toBeEnabled();
	await expect(pin('Today')).toHaveCount(0);
	await expect(pin('Operations')).toHaveCount(0);
	await expect(pin('DEMO board')).toHaveCount(0);
	expect(jira.writes.map((w) => w.path)).toEqual(['api/3/mypreferences']);
});

test('Favorites: another site or account never starts with the previous user’s cached folders', async ({ page }) => {
	const jira = await fakeJira(page);
	jira.favoritePreferences.set('demo.atlassian.net', '[[""],["Private folder","mine"]]');
	await signIn(page);
	const favorites = page.getByRole('region', { name: 'Favorites' });
	await expect(favorites).toContainText('Private folder');
	jira.offline = true;
	await signIn(page, 'https://other.atlassian.net');
	await expect(favorites).not.toContainText('Private folder');
	await signIn(page);
	await expect(favorites).toContainText('Private folder');
	await page.route('**/api/login', (route) => route.fulfill({ json: {
		user: { id: 'alternate', name: 'Alternate' }, site: 'https://demo.atlassian.net', kind: 'cloud'
	} }));
	await signIn(page);
	await expect(favorites).not.toContainText('Private folder');
});

test('large favorites publish only complete sets and work in another browser', async ({ page, browser }) => {
	const jira = await fakeJira(page);
	const host = 'demo.atlassian.net';
	// An existing full Jira preference, with an emoji crossing a part boundary after adding the pin.
	const folder = 'A'.repeat(230) + '📁' + 'B'.repeat(12);
	const legacy = JSON.stringify([[''], [folder]]);
	expect(legacy.length).toBe(255);
	jira.favoritePreferences.set(host, legacy);
	await signIn(page);
	await page.locator('main [data-key="DEMO-1"]').click();
	const pin = page.getByRole('button', { name: 'Add issue to Favorites' });
	const block = '**/api/3/mypreferences?key=jiro.favorites.v1.*.1';
	await page.route(block, (route) => route.request().method() === 'PUT' ? route.fulfill({ status: 403 }) : route.fallback());
	await pin.click();
	await expect(page.getByText(/Jira refused the favorites preference/).first()).toBeVisible();
	expect([...jira.favoritePreferences.values()]).toEqual([legacy]);
	await page.unroute(block);
	// A gateway returning 200 instead of 204 is OK only if the part really made it to Jira.
	await page.route(block, async (route) => {
		if (route.request().method() !== 'PUT') return route.fallback();
		const key = new URL(route.request().url()).searchParams.get('key')!;
		jira.favoritePreferences.set(`${host}:${key}`, route.request().postData()!);
		await route.fulfill({ status: 200 });
	});
	await pin.click();
	await expect(page.getByRole('button', { name: 'Remove issue from Favorites' })).toBeVisible();
	expect(jira.favoritePreferences.size).toBe(3);
	for (const text of jira.favoritePreferences.values()) expect(text.length).toBeLessThanOrEqual(255);
	const other = await browser.newPage();
	try {
		(await fakeJira(other)).favoritePreferences = jira.favoritePreferences;
		await signIn(other);
		await expect(other.getByRole('button', { name: folder, exact: true })).toBeVisible();
		await other.locator('main [data-key="DEMO-1"]').click();
		const remove = other.getByRole('button', { name: 'Remove issue from Favorites' });
		const parts = new Map(jira.favoritePreferences);
		await other.route(block, (route) => route.fulfill({ status: 404 }));
		await remove.click();
		await expect(other.getByText(/Could not load all favorites/).first()).toBeVisible();
		expect(jira.favoritePreferences).toEqual(parts);
		await other.unroute(block);
		const root = '**/api/3/mypreferences?key=jiro.favorites.v1';
		await other.route(root, (route) => route.request().method() === 'PUT'
			? route.fulfill({ contentType: 'text/html', body: '<html>Sign in</html>' })
			: route.fallback());
		await remove.click();
		await expect(other.getByText(/Could not confirm/).first()).toBeVisible();
		expect(jira.favoritePreferences).toEqual(parts);
		await other.unroute(root);
		await remove.click();
		await expect.poll(() => [...jira.favoritePreferences.values()]).toEqual([legacy]);
	} finally {
		await other.close();
	}
});

test('two tabs serialize the Jira preference read and write', async ({ page, context }) => {
	const jira = await fakeJira(page);
	await signIn(page);
	await page.getByRole('button', { name: 'New folder' }).waitFor();
	const other = await context.newPage();
	(await fakeJira(other)).favoritePreferences = jira.favoritePreferences;
	await other.goto('/mine');
	await other.getByRole('button', { name: 'New folder' }).waitFor();
	await page.locator('main [data-key="DEMO-1"]').click();
	await other.locator('main [data-key="DEMO-2"]').click();
	const release = Promise.withResolvers<void>();
	await page.route('**/api/3/mypreferences?key=jiro.favorites.v1', async (route) => {
		if (route.request().method() === 'PUT') await release.promise;
		await route.fallback();
	});
	const pending = page.waitForRequest((req) => req.method() === 'PUT' && req.url().includes('jiro.favorites.v1'));
	await page.getByRole('button', { name: 'Add issue to Favorites' }).click();
	await pending;
	try {
		await other.getByRole('button', { name: 'Add issue to Favorites' }).click();
		await expect.poll(() => other.evaluate(async () => (await navigator.locks.query()).pending?.some((lock) => lock.name?.startsWith('jiro:favorites:')))).toBe(true);
	} finally {
		release.resolve();
	}
	await expect(other.getByRole('button', { name: 'Remove issue from Favorites' })).toBeVisible();
	const pins = JSON.parse(jira.favoritePreferences.get('demo.atlassian.net')!)[0];
	expect(pins).toEqual(expect.arrayContaining(['i-DEMO-1', 'i-DEMO-2']));
});

test.describe('Favorites on a phone', () => {
	test.use({ viewport: { width: 382, height: 580 }, isMobile: true, hasTouch: true, contextOptions: { reducedMotion: 'reduce' } });

	test('holding a view opens its actions without navigating or selecting text', async ({ page }) => {
		const jira = await fakeJira(page);
		jira.filters = [{ id: '7', name: 'Exports', jql: 'project = DEMO' }];
		await signIn(page);
		await page.getByRole('button', { name: 'Menu', exact: true }).tap();
		const sidebar = page.getByRole('navigation', { name: 'Sidebar' });
		const row = sidebar.getByRole('group', { name: 'Exports' });
		await expect(row.getByRole('button', { name: 'More actions' })).toHaveCSS('pointer-events', 'none');
		const item = row.getByRole('button', { name: 'Exports' });
		await item.scrollIntoViewIfNeeded();
		const b = (await item.boundingBox())!;
		const touch = await page.context().newCDPSession(page);
		await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + b.width / 2, y: b.y + b.height / 2 }] });
		await expect(page.getByRole('option', { name: 'Add to Favorites' })).toBeVisible();
		await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
		await page.getByRole('option', { name: 'Add to Favorites' }).tap();
		await expect(sidebar.getByRole('region', { name: 'Favorites' })).toContainText('Exports');
		await expect(page.getByRole('heading', { name: 'My issues' })).toBeVisible();
		expect(await page.evaluate(() => getSelection()?.toString())).toBe('');
	});

	test('a touch drag reorders loose favorites without opening a view or closing the drawer', async ({ page }) => {
		const jira = await fakeJira(page);
		jira.filters = [{ id: '2', name: 'Zulu', jql: 'project = DEMO' }, { id: '1', name: 'Alpha', jql: 'project = DEMO' }];
		jira.favoriteFilters = new Set(['1', '2']);
		await signIn(page);
		await page.getByRole('button', { name: 'Menu', exact: true }).tap();
		const pins = page.getByRole('region', { name: 'Favorites' });
		const first = pins.getByRole('button', { name: 'Reorder Alpha' });
		await first.scrollIntoViewIfNeeded();
		const a = (await first.boundingBox())!;
		const b = (await pins.getByRole('button', { name: 'Reorder Zulu' }).boundingBox())!;
		const x = a.x + a.width / 2;
		const touch = await page.context().newCDPSession(page);
		await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: a.y + a.height / 2 }] });
		await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: b.y + b.height / 2 }] });
		await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
		await expect(pins.getByRole('button', { name: /^(Alpha|Zulu)$/ })).toHaveText(['Zulu', 'Alpha']);
		await expect(page.getByRole('heading', { name: 'My issues' })).toBeVisible();
		await expect(page.getByRole('dialog')).toHaveCount(0);
	});
});

test('Favorites: a fresh device reads Jira space and board stars beyond active spaces, with no writes', async ({ page }) => {
	const jira = await fakeJira(page);
	await page.route('**/agile/1.0/board/81/configuration', (route) =>
		route.fulfill({ json: { filter: { id: '70' }, columnConfig: { columns: [] } } }));
	const pref = jira.favoritePreferences;
	const host = 'demo.atlassian.net';
	pref.set(host, '[["","p-DEMO","b-81","i-OPS-77"],["Today"]]');
	let starred = true;
	await page.route('**/api/2/project/search?*', (route) => {
		const startAt = Number(new URL(route.request().url()).searchParams.get('startAt'));
		const values = startAt ? [{ key: 'OPS', name: 'Operations', favourite: starred }] : [{ key: 'DEMO', name: 'Demo project', favourite: false }];
		return route.fulfill({ json: { startAt, values, total: 2 } });
	});
	await page.route('**/agile/1.0/board?*', (route) => {
		const query = new URL(route.request().url()).searchParams;
		if (query.has('projectKeyOrId')) return route.fulfill({ json: { values: [] } });
		const startAt = Number(query.get('startAt'));
		const values = startAt ? [{ id: 7, name: 'Field work', type: 'scrum', favourite: starred }] :
			[{ id: 81, name: 'On call', type: 'kanban' }, { id: 82, name: 'Unrelated', type: 'kanban' }];
		return route.fulfill({ json: { startAt, values, isLast: startAt === 2 } });
	});
	await page.route('**/api/2/search/jql', (route) => {
		const body = route.request().postDataJSON();
		if (body.jql !== 'key in (OPS-77)') return route.fallback();
		expect(body.fields).toEqual(['summary']);
		return route.fulfill({ json: { issues: [{ key: 'OPS-77', fields: { summary: 'Replace pump' } }] } });
	});
	await signIn(page);
	const favorites = page.getByRole('region', { name: 'Favorites' });
	const pin = (name: string) => favorites.getByRole('button', { name, exact: true });
	for (const name of ['Operations', 'Demo project', 'Field work', 'On call', 'OPS-77 · Replace pump']) await expect(pin(name)).toBeEnabled();
	await expect(page.getByRole('navigation', { name: 'Sidebar' })).not.toContainText('Unrelated');
	expect(jira.writes).toEqual([]);
	await pin('Operations').click({ button: 'right' });
	await page.getByRole('option', { name: 'Hide from Jiro Favorites' }).click();
	await expect(pin('Operations')).toHaveCount(0);
	await expect.poll(() => pref.get(host)).toContain('!p-OPS');
	await page.reload();
	await expect(pin('OPS-77 · Replace pump')).toBeVisible();
	await expect(pin('Operations')).toHaveCount(0);
	await pin('Favorites').click({ button: 'right' });
	await page.getByRole('option', { name: 'Restore Jira favorites' }).click();
	await expect(pin('Operations')).toBeVisible();
	await pin('Operations').click({ button: 'right' });
	await page.getByRole('option', { name: 'Move to Today' }).click();
	await expect.poll(() => pref.get(host)).toContain('["Today","~p-OPS"]');
	await expect(favorites.locator('[data-group="Today"]')).toContainText('Operations');
	starred = false;
	pref.set(host, pref.get(host)!.replace('"b-81"', '"b-81","recent"'));
	await page.getByRole('button', { name: 'Sync', exact: true }).click();
	await expect(pin('Recently updated')).toBeVisible();
	await expect(pin('OPS-77 · Replace pump')).toBeVisible();
	await expect(pin('Operations')).toHaveCount(0);
	await expect(pin('Field work')).toHaveCount(0);
	await expect(pin('Demo project')).toBeEnabled();
	await expect(pin('On call')).toBeEnabled();
	expect(jira.writes.map((w) => w.path)).toEqual(Array(3).fill('api/3/mypreferences'));
});

test('Favorites: a board pin works without directory access and loses its name when access is revoked', async ({ page }) => {
	const jira = await fakeJira(page);
	jira.favoritePreferences.set('demo.atlassian.net', '[["","b-7"]]');
	let allowed = true;
	await page.route('**/agile/1.0/board?*', (route) => route.fulfill({ status: 403, json: {} }));
	await page.route('**/agile/1.0/board/7', (route) => route.fulfill(allowed ?
		{ json: { id: 7, name: 'Field work', type: 'scrum' } } : { status: 404, json: {} }));
	await signIn(page);
	const favorites = page.getByRole('region', { name: 'Favorites' });
	await expect(favorites.getByRole('button', { name: 'Field work' })).toBeEnabled();
	allowed = false;
	await page.getByRole('button', { name: 'Sync', exact: true }).click();
	await expect(favorites.getByRole('button', { name: 'Board 7' })).toBeDisabled();
	await expect(page.getByRole('navigation', { name: 'Sidebar' })).not.toContainText('Field work');
	expect(jira.writes).toEqual([]);
});

test('Favorites: slow board configuration keeps the star and name from a concurrent Sync', async ({ page }) => {
	await fakeJira(page);
	let starred = false;
	await page.route('**/agile/1.0/board?*', (route) => route.fulfill({ json: {
		values: [{ id: 7, name: starred ? 'Renamed' : 'Original', type: 'scrum', favourite: starred }], isLast: true
	} }));
	const config = Promise.withResolvers<void>();
	const started = page.waitForRequest('**/board/7/configuration');
	await page.route('**/board/7/configuration', async (route) => {
		await config.promise;
		await route.fallback();
	});
	await signIn(page);
	await started;
	starred = true;
	await page.getByRole('button', { name: 'Sync', exact: true }).click();
	const board = page.getByRole('region', { name: 'Favorites' }).getByRole('button', { name: 'Renamed' });
	await expect(board).toBeVisible();
	const resolved = page.waitForRequest('**/board/7/sprint?*');
	config.resolve();
	await resolved;
	await board.click();
	await expect(page.getByRole('heading', { name: 'Renamed' })).toBeVisible();
});
