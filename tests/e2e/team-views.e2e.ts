import { expect, test } from '@playwright/test';
import { fakeJira, signIn } from './jira.ts';

test('Atlassian sign-in respects shared view access and keeps the sidebar icon separate from Jira permissions and favorites', async ({ page }) => {
	const jira = await fakeJira(page);
	const site = 'https://demo.atlassian.net';
	const target = { id: '81', name: 'Exports', jql: 'project = DEMO' };
	jira.filters = [target];
	const shared = { ...target, id: 'f-81', symbol: 'Flag', revision: 'original', owner: true };
	const included = { ...shared, id: 'f-82', name: 'Planning', owner: false };
	const writes: unknown[] = [];
	await page.route(/\/api\/3\/filter\/8[12]$/, (route) => {
		const own = route.request().url().endsWith('81');
		const filter = own ? target : included;
		return route.fulfill({ json: {
			...filter, id: own ? '81' : '82', owner: { accountId: own ? 'me' : 'another', displayName: own ? 'Egor' : 'Ann' },
			sharePermissions: [{ type: 'group', group: { name: 'Analytics' } }]
		} });
	});
	await page.route('**/api/oauth', (route) => route.fulfill({ json: route.request().method() === 'GET' ? { site } : { url: '/login?oauth=finish' } }));
	await page.route('**/api/oauth/finish', (route) => route.fulfill({ json: {
		user: { id: 'me', name: 'Egor Tester' }, sessionId: jira.sessionId, site, kind: 'cloud', oauth: true
	} }));
	await page.route('**/api/team-views', async (route) => {
		const req = route.request();
		expect(req.headers()['x-jiro-session']).toBe(jira.sessionId);
		if (req.method() === 'GET') return route.fulfill({ json: [included, shared] });
		writes.push(req.postDataJSON());
		shared.symbol = req.postDataJSON().symbol;
		await route.fulfill({ json: {} });
	});
	await page.goto('/login');
	await page.getByRole('button', { name: 'Continue with Atlassian' }).click();
	const views = page.getByRole('region', { name: 'Views', exact: true });
	const visible = views.getByRole('button', { name: 'Planning Shared' });
	await expect(visible).toHaveCount(1);
	await visible.click();
	await expect(page.getByRole('heading', { name: 'Planning' })).toBeVisible();
	// Jira allows this editor to update the query, independently of team ownership.
	await page.route('**/api/2/filter/82', (route) => {
		expect(route.request().method()).toBe('PUT');
		included.jql = route.request().postDataJSON().jql;
		return route.fulfill({ json: { id: '82', jql: included.jql } });
	});
	await page.getByRole('button', { name: 'Edit view query' }).click();
	const query = page.getByRole('searchbox', { name: 'View query' });
	const edited = 'project = DEMO AND priority = High';
	await query.fill(edited);
	await query.press('Enter');
	await page.getByRole('button', { name: 'Save query', exact: true }).click();
	await expect(page.getByRole('button', { name: 'Revert' })).toHaveCount(0);
	await expect(query).toHaveValue(edited);
	expect(included.jql).toBe(edited);
	await visible.click({ button: 'right' });
	await expect(page.getByRole('option', { name: 'Add to Favorites' })).toBeVisible();
	await page.getByRole('option', { name: 'Share…' }).click();
	await expect(page.getByText('Only the owner can share this view.')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Save icon' })).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Add a person, space or group…' })).toHaveCount(0);
	await page.keyboard.press('Escape');
	const owner = views.getByRole('button', { name: 'Exports Shared' });
	await expect(owner).toHaveCount(1);
	await owner.click({ button: 'right' });
	await page.getByRole('option', { name: 'Share…' }).click();
	await page.getByRole('button', { name: 'Rocket', exact: true }).click();
	await page.getByRole('button', { name: 'Save icon' }).click();
	await expect.poll(() => writes).toEqual([{ id: '81', revision: 'original', symbol: 'Rocket' }]);
	await expect(owner.locator('svg.lucide-rocket')).toBeVisible();
	expect(jira.favoriteFilters.size).toBe(0);
});

const demo = { id: '123', key: 'DEMO', name: 'Demo' };
const owner = { accountId: 'me', displayName: 'Egor Tester' };
const saved = { id: '47', name: 'Exports', jql: 'project = DEMO', owner, sharePermissions: [] };

test('A saved view shares only with the selected space, keeping existing roles, editors and favorites', async ({ page }) => {
	const jira = await fakeJira(page);
	const writes: unknown[] = [];
	const role = { type: 'project', project: demo, role: { name: 'Developers' } };
	const full = { type: 'project', project: demo };
	// Even when Jiro asks for a private view, respect the access Jira actually reports.
	jira.createdFilterShares = [role];
	await page.route('**/api/2/project/search?*', (route) => route.fulfill({ json: { values: [demo], isLast: true } }));
	await page.route('**/api/3/filter/500', (route) => route.fulfill({ json: {
		...jira.filters[0], owner,
		sharePermissions: writes.length ? [role, full] : [role],
		editPermissions: [{ type: 'user', user: { displayName: 'Ann Lee' } }]
	} }));
	await page.route('**/api/3/filter/500/permission', (route) => {
		const req = route.request();
		expect(req.method()).toBe('POST');
		expect(req.headers()['x-jiro-session']).toBe(jira.sessionId);
		writes.push(req.postDataJSON());
		return route.fulfill({ status: 201, json: [role, full] });
	});
	await signIn(page);
	await page.getByRole('button', { name: 'Search', exact: true }).click();
	const box = page.getByRole('searchbox', { name: 'Search Jira' });
	await box.fill('export');
	await box.press('Enter');
	await page.getByRole('button', { name: 'Save search to Favorites' }).click();
	await page.getByRole('textbox', { name: 'View name' }).fill('Exports');
	await page.keyboard.press('Enter');
	await expect(page.getByRole('button', { name: 'Share view' })).toBeVisible();
	await expect(page.getByText('Jira saved this view with shared access.', { exact: false })).toBeVisible();
	expect(jira.writes.find((w) => w.path === 'api/2/filter')?.body).toMatchObject({ sharePermissions: [], editPermissions: [] });
	await page.getByRole('button', { name: 'Share view' }).click();
	await expect(page.getByText('Space · Demo · Developers')).toBeVisible();
	await expect(page.getByText('Ann Lee', { exact: true })).toBeVisible();
	const add = page.getByRole('button', { name: 'Add a person, space or group…' });
	await add.click();
	await page.getByRole('option', { name: /Demo \(DEMO\)/ }).click();
	await expect(page.getByText('Everyone in space · Demo (DEMO)')).toBeVisible();
	expect(writes).toEqual([]);
	await page.getByRole('button', { name: 'Share read-only' }).click();
	await expect(page.getByText('Space · Demo', { exact: true })).toBeVisible();
	await expect(page.getByText('Space · Demo · Developers')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Show in sidebars' })).toHaveCount(0);
	await add.click();
	await expect(page.getByRole('option', { name: /Demo \(DEMO\)/ })).toHaveCount(0);
	expect(writes).toEqual([{ type: 'project', projectId: '123', rights: 1 }]);
	expect(jira.favoriteFilters.has('500')).toBe(true);
});

test('Mobile sharing uses stable group IDs and does not send on selection or denied directory access', async ({ page }) => {
	const jira = await fakeJira(page);
	jira.filters = [saved];
	const group = { name: 'Analytics', groupId: 'example-id' };
	const writes: unknown[] = [];
	await page.route('**/api/3/filter/47', (route) => route.fulfill({ json: {
		...saved, sharePermissions: writes.length ? [{ type: 'group', group }] : []
	} }));
	await page.route('**/api/3/groups/picker?*', (route) => route.request().url().includes('denied')
		? route.fulfill({ status: 403, json: {} }) : route.fulfill({ json: { groups: [group] } }));
	await page.route('**/api/3/filter/47/permission', (route) => {
		writes.push(route.request().postDataJSON());
		return route.fulfill({ status: 201, json: [{ type: 'group', group }] });
	});
	await signIn(page);
	await page.locator('nav').getByRole('button', { name: 'Exports' }).click();
	await page.setViewportSize({ width: 390, height: 744 });
	await page.getByRole('button', { name: 'Share view' }).click();
	await expect(page.getByText('Private', { exact: true })).toBeVisible();
	await page.getByRole('button', { name: 'Add a person, space or group…' }).click();
	const input = page.getByPlaceholder('People, spaces or groups…');
	await input.fill('denied');
	await expect(page.getByText(/Jira group search unavailable/)).toBeVisible();
	await input.fill('analytic');
	await page.getByRole('option', { name: /Analytics/ }).click();
	const commit = page.getByRole('button', { name: 'Share read-only' });
	await expect(commit).toBeVisible();
	expect(writes).toEqual([]);
	await commit.click();
	await expect(page.getByText('Group · Analytics', { exact: true })).toBeVisible();
	await expect(commit).toHaveCount(0);
	expect(writes).toEqual([{ type: 'group', groupId: group.groupId, rights: 1 }]);
});

test('Sharing refuses stale queries, broad access, denied writes and unverified outcomes', async ({ page }) => {
	const jira = await fakeJira(page);
	jira.filters = [saved];
	let filter = { ...saved, sharePermissions: [] as { type: string }[] };
	let posts = 0;
	await page.route('**/api/2/project/search?*', (route) => route.fulfill({ json: { values: [demo], isLast: true } }));
	await page.route('**/api/3/filter/47', (route) => route.fulfill({ json: filter }));
	await page.route('**/api/3/filter/47/permission', (route) => route.fulfill({ status: ++posts === 1 ? 403 : 201, json: {} }));
	await signIn(page);
	await page.locator('nav').getByRole('button', { name: 'Exports' }).click();
	const share = page.getByRole('button', { name: 'Share view' });
	const add = page.getByRole('button', { name: 'Add a person, space or group…' });
	const commit = page.getByRole('button', { name: 'Share read-only' });
	async function select() {
		await share.click();
		await add.click();
		await page.getByRole('option', { name: /Demo \(DEMO\)/ }).click();
	}
	await select();
	filter.jql = 'project = OPS';
	await commit.click();
	await expect(page.getByRole('alert')).toContainText('view changed');
	expect(posts).toBe(0);
	await page.keyboard.press('Escape');
	await select();
	await commit.click();
	await expect(page.getByRole('alert')).toContainText('Jira denied sharing');
	await page.keyboard.press('Escape');
	await select();
	await commit.click();
	await expect(page.getByRole('alert')).toContainText('could not be confirmed');
	await expect(commit).toHaveCount(0);
	await page.keyboard.press('Escape');
	filter.sharePermissions = [{ type: 'global' }];
	await share.click();
	await expect(page.getByText('Public', { exact: true }).first()).toBeVisible();
	await expect(add).toHaveCount(0);
	expect(posts).toBe(2);
});

test('Sharing with one person requires a live directory result and confirms the account', async ({ page }) => {
	const jira = await fakeJira(page);
	jira.filters = [saved];
	const person = { accountId: 'live-user', displayName: 'Ann Lee', accountType: 'atlassian' };
	const writes: unknown[] = [];
	await page.route('**/api/3/filter/47', (route) => route.fulfill({ json: {
		...saved, sharePermissions: writes.length ? [{ type: 'user', user: person }] : []
	} }));
	await page.route('**/api/3/groups/picker?*', (route) => route.fulfill({ json: { groups: [] } }));
	await page.route('**/api/3/user/search?*', (route) => route.fulfill({ json: [
		person, { ...person, accountId: 'inactive', active: false }, { ...person, accountId: 'bot', accountType: 'app' }
	] }));
	await page.route('**/api/3/filter/47/permission', (route) => {
		writes.push(route.request().postDataJSON());
		return route.fulfill({ status: 201, json: [{ type: 'user', user: person }] });
	});
	await signIn(page);
	await page.locator('nav').getByRole('button', { name: 'Exports' }).click();
	await page.getByRole('button', { name: 'Share view' }).click();
	await page.getByRole('button', { name: 'Add a person, space or group…' }).click();
	await page.getByPlaceholder('People, spaces or groups…').fill('Ann');
	await page.getByRole('option', { name: /Ann Lee/ }).click();
	await expect(page.getByText('Account ID · live-user')).toBeVisible();
	expect(writes).toEqual([]);
	await page.getByRole('button', { name: 'Share read-only' }).click();
	await expect(page.getByText('Can view', { exact: true })).toBeVisible();
	expect(writes).toEqual([{ type: 'user', accountId: person.accountId, rights: 1 }]);
});

test('An owner promotes a viewer and revokes each grant by id without replacing unrelated Jira access', async ({ page }) => {
	const jira = await fakeJira(page);
	const group = { type: 'group', group: { groupId: 'analytics', name: 'Analytics' } };
	const person = { type: 'user', user: { displayName: 'Ann Lee', accountId: 'ann' } };
	const role = { id: 11, type: 'project', project: demo, role: { id: 8, name: 'Developers' } };
	const filter = {
		...saved, sharePermissions: [role, { ...person, id: 12 }],
		editPermissions: [{ ...group, id: 14 }] as Array<{ id: number } & (typeof group | typeof person)>
	};
	jira.filters = [filter];
	const writes: unknown[] = [];
	await page.route('**/api/3/filter/47', (route) => {
		const req = route.request();
		if (req.method() === 'PUT') {
			expect(req.headers()['x-jiro-session']).toBe(jira.sessionId);
			writes.push(req.postDataJSON());
			filter.editPermissions.push({ ...person, id: 15 });
		}
		return route.fulfill({ json: filter });
	});
	await page.route('**/api/3/filter/47/permission/*', (route) => {
		const req = route.request();
		expect(req.method()).toBe('DELETE');
		expect(req.headers()['x-jiro-session']).toBe(jira.sessionId);
		const id = Number(req.url().split('/').at(-1));
		writes.push(id);
		filter.sharePermissions = filter.sharePermissions.filter((p) => p.id !== id);
		filter.editPermissions = filter.editPermissions.filter((p) => p.id !== id);
		return route.fulfill({ status: 204 });
	});
	await signIn(page);
	await page.locator('nav').getByRole('button', { name: 'Exports' }).click();
	await page.getByRole('button', { name: 'Share view' }).click();
	await expect(page.getByRole('button', { name: /Manage Space/ })).toHaveCount(0);
	const viewer = page.getByRole('button', { name: 'Manage Ann Lee · Can view' });
	const editor = page.getByRole('button', { name: 'Manage Ann Lee · Can edit' });
	await viewer.click();
	expect(writes).toEqual([]);
	await page.getByRole('button', { name: 'Grant edit access' }).click();
	await expect(editor).toBeVisible();
	expect(writes).toEqual([{ name: 'Exports', editPermissions: [
		{ type: 'group', group: { groupId: 'analytics' } }, { type: 'user', user: { accountId: 'ann' } }
	] }]);
	await editor.click();
	await page.getByRole('button', { name: 'Remove edit access' }).click();
	await expect(editor).toHaveCount(0);
	await viewer.click();
	await page.getByRole('button', { name: 'Remove read access' }).click();
	await expect(viewer).toHaveCount(0);
	await expect(page.getByText('Space · Demo · Developers')).toBeVisible();
	await expect(page.getByText('Group · Analytics')).toBeVisible();
	expect(writes.slice(1)).toEqual([15, 12]);
	expect(jira.writes).toEqual([]);
});

test('A changed Jira permission cannot be revoked from a stale grant list', async ({ page }) => {
	const jira = await fakeJira(page);
	const group = { type: 'group', id: 18, group: { groupId: 'analytics', name: 'Analytics' } };
	const filter = { ...saved, sharePermissions: [group], editPermissions: [] };
	jira.filters = [filter];
	let deletes = 0;
	await page.route('**/api/3/filter/47', (route) => route.fulfill({ json: filter }));
	await page.route('**/api/3/filter/47/permission/*', (route) => { deletes++; return route.fulfill({ status: 204 }); });
	await signIn(page);
	await page.locator('nav').getByRole('button', { name: 'Exports' }).click();
	await page.getByRole('button', { name: 'Share view' }).click();
	await page.getByRole('button', { name: 'Manage Group · Analytics · Can view' }).click();
	group.group.groupId = 'different';
	await page.getByRole('button', { name: 'Remove read access' }).click();
	await expect(page.getByRole('alert')).toContainText('view changed');
	expect(deletes).toBe(0);
});
