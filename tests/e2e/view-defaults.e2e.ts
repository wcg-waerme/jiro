import { expect, test, type Page } from '@playwright/test';
import { fakeJira, signIn } from './jira.ts';

const site = 'https://demo.atlassian.net';
const key = 'demo.atlassian.net:jiro.settings.v1.view.f-81';
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const display = (page: Page) => page.getByRole('dialog', { name: 'Display' });
const heading = (page: Page) => page.getByRole('heading', { name: 'Exports' });
const open = (page: Page) => page.getByRole('region', { name: 'Views', exact: true }).getByRole('button', { name: 'Exports Shared' }).click();
const initial = () => ({ mode: 'list', group: 'priority' } as Record<string, unknown>);

async function start(page: Page, own = true, defaults = initial(), inMyViews = false) {
	const jira = await fakeJira(page);
	const saved = {
		id: '81', name: 'Exports', jql: 'project = DEMO', owner: { accountId: own ? 'me' : 'other' },
		sharePermissions: [{ type: 'group', group: { groupId: 'demo' } }], editPermissions: []
	};
	if (inMyViews) jira.filters.push(saved);
	const row = { id: 'f-81', name: saved.name, jql: saved.jql, symbol: 'Flag', revision: 'one' as string | null, owner: own, defaults };
	const writes: unknown[] = [];
	await page.route('**/api/3/filter/81', (route) => route.fulfill({ json: saved }));
	await page.route('**/api/oauth', (route) => route.fulfill({ json: route.request().method() === 'GET' ? { site } : { url: '/login?oauth=finish' } }));
	await page.route('**/api/oauth/finish', (route) => route.fulfill({ json: {
		user: { id: 'me', name: 'Egor Tester' }, sessionId: jira.sessionId, site, kind: 'cloud', oauth: true
	} }));
	await page.route('**/api/team-views', (route) => {
		const request = route.request();
		expect(request.headers()['x-jiro-session']).toBe(jira.sessionId);
		if (request.method() === 'GET') {
			const defaults = Object.keys(row.defaults).length ? row.defaults : undefined;
			return route.fulfill({ json: row.revision ? [{ ...row, defaults }] : [] });
		}
		const data = request.postDataJSON();
		writes.push(data);
		if (data.revision !== row.revision) return route.fulfill({ status: 409, json: {} });
		row.defaults = data.defaults;
		row.revision = 'two';
		return route.fulfill({ json: { revision: row.revision } });
	});
	await page.goto('/login');
	await button(page, 'Continue with Atlassian').click();
	await open(page);
	await expect(heading(page)).toBeVisible();
	return { jira, saved, writes, row };
}

async function changeGroup(page: Page, group = 'reporter') {
	await button(page, 'Display').click();
	await display(page).getByLabel('Grouping').selectOption(group);
	await page.keyboard.press('Escape');
	await expect(button(page, 'Save for me')).toBeVisible();
}

async function chooseStatus(page: Page) {
	await page.locator('main [data-key="DEMO-1"]').first().waitFor();
	await button(page, 'Filter').click();
	await page.getByRole('option', { name: /^Status\s*\d?$/ }).click();
	await page.getByRole('option', { name: /In Development/ }).click();
	await page.keyboard.press('Escape');
}

test('Shared display and filters reset on leaving and only Save for me persists personal overrides', async ({ page }) => {
	const { jira, writes } = await start(page, false);
	await changeGroup(page);
	await chooseStatus(page);
	await button(page, 'More save options').click();
	await expect(page.getByText('Only the owner can set defaults', { exact: false })).toBeVisible();
	await expect(button(page, 'Save for everyone with access')).toHaveCount(0);
	await page.keyboard.press('Escape');
	await page.getByRole('navigation', { name: 'Sidebar' }).getByRole('button', { name: 'My issues' }).click();
	await expect(page.getByRole('heading', { name: 'My issues' })).toBeVisible();
	await open(page);
	await expect(button(page, 'Save for me')).toHaveCount(0);
	await expect(button(page, 'Remove In Development filter')).toHaveCount(0);
	await button(page, 'Display').click();
	await expect(display(page).getByLabel('Grouping')).toHaveValue('priority');
	await page.keyboard.press('Escape');
	expect(jira.settings.has(key)).toBe(false);
	await changeGroup(page);
	await chooseStatus(page);
	await button(page, 'Save for me').click();
	await expect.poll(() => jira.settings.get(key)).toBe(JSON.stringify({ group: 'reporter', facets: ['s:In Development'] }));
	await expect(button(page, 'Save for me')).toHaveCount(0);
	await button(page, 'Display').click();
	await expect(display(page).getByLabel('Grouping')).toHaveValue('reporter');
	await button(page, 'Reset my settings to shared defaults').click();
	await expect(display(page).getByLabel('Grouping')).toHaveValue('priority');
	await expect.poll(() => jira.settings.get(key)).toBe('{}');
	expect(writes).toEqual([]);
	expect(jira.writes).toEqual([]);
});

test('Shared defaults require a second confirmation and publish the selected group, quick filters and board without a sidebar change', async ({ page }) => {
	const { jira, writes } = await start(page);
	await changeGroup(page);
	await chooseStatus(page);
	await button(page, 'Display').click();
	await display(page).getByRole('button', { name: 'Board', exact: true }).click();
	await display(page).getByLabel('Subgroup').selectOption('priority');
	await page.keyboard.press('Escape');
	await button(page, 'More save options').click();
	await button(page, 'Save for everyone with access').click();
	await expect(page.getByText('Filters · In Development')).toBeVisible();
	expect(writes).toEqual([]);
	await button(page, 'Save shared defaults').click();
	await expect(button(page, 'Save for me')).toHaveCount(0);
	expect(writes).toEqual([{ id: '81', revision: 'one', defaults: {
		mode: 'board', group: 'reporter', boardSubgroup: 'priority', facets: ['s:In Development']
	} }]);
	expect(jira.settings.has(key)).toBe(false);
	expect(jira.writes).toEqual([]);
	await button(page, 'Display').click();
	await expect(display(page).getByRole('button', { name: 'Board', exact: true })).toHaveAttribute('aria-pressed', 'true');
	await expect(display(page).getByLabel('Subgroup')).toHaveValue('priority');
});

test('A changed owner or concurrent publication preserves a temporary layout and prevents stale changes', async ({ page }) => {
	const { saved, writes, row } = await start(page);
	await changeGroup(page);
	await button(page, 'More save options').click();
	await button(page, 'Save for everyone with access').click();
	saved.owner.accountId = 'other';
	await button(page, 'Save shared defaults').click();
	await expect(page.getByRole('alert')).toContainText('access changed');
	expect(writes).toEqual([]);
	await page.keyboard.press('Escape');
	saved.owner.accountId = 'me';
	await button(page, 'More save options').click();
	await button(page, 'Save for everyone with access').click();
	row.revision = 'newer';
	row.defaults.group = 'team';
	await button(page, 'Save shared defaults').click();
	await expect(page.getByRole('alert')).toContainText('view changed');
	await expect(button(page, 'Save for me')).toBeVisible();
	await button(page, 'Discard changes').click();
	await button(page, 'Display').click();
	await expect(display(page).getByLabel('Grouping')).toHaveValue('team');
});

test('Narrow view keeps assignee filters private and the split save control in reach', async ({ page }) => {
	const { jira, writes } = await start(page);
	await page.setViewportSize({ width: 466, height: 678 });
	await page.locator('main [data-key="DEMO-1"]').first().waitFor();
	await button(page, 'Filter').click();
	await page.getByRole('option', { name: /^Assignee/ }).click();
	await page.getByRole('option', { name: /^Ann Lee/ }).click();
	await page.keyboard.press('Escape');
	await expect(button(page, 'Save for me')).toBeInViewport({ ratio: 1 });
	await expect(button(page, 'Display')).toBeInViewport({ ratio: 1 });
	await button(page, 'More save options').click();
	await expect(page.getByText('People filters and large selections', { exact: false })).toBeVisible();
	await expect(button(page, 'Save for everyone with access')).toHaveCount(0);
	await page.keyboard.press('Escape');
	await button(page, 'Save for me').click();
	await expect.poll(() => jira.settings.get(key)).toBe(JSON.stringify({ people: ['ann'] }));
	expect(writes).toEqual([]);
});

test('Saving a Jira query preserves a concurrent edit and keeps the local draft available', async ({ page }) => {
	const { jira, saved, writes } = await start(page);
	await button(page, 'Edit view query').click();
	const query = page.getByRole('searchbox', { name: 'View query' });
	const local = 'project = DEMO AND priority = High';
	await query.fill(local);
	await query.press('Enter');
	saved.jql = 'project = DEMO AND priority = Low';
	await button(page, 'Save query').click();
	await expect(page.getByText('This query changed in Jira.', { exact: false })).toBeVisible();
	await expect(query).toHaveValue(local);
	expect(jira.writes).toEqual([]);
	expect(writes).toEqual([]);
});

test('a direct Cloud view with no access expansion still needs an explicit personal save', async ({ page }) => {
	const jira = await fakeJira(page);
	await signIn(page);
	await page.route('**/api/2/filter/81?*', (route) => {
		const expand = new URL(route.request().url()).searchParams.get('expand');
		expect(expand).toContain('sharePermissions,editPermissions');
		return route.fulfill({ json: { id: '81', name: 'Exports', jql: 'project = DEMO' } });
	});
	await page.goto('/f-81');
	await expect(heading(page)).toBeVisible();
	await changeGroup(page);
	await chooseStatus(page);
	expect(jira.settings.has(key)).toBe(false);
	await button(page, 'Save for me').click();
	await expect.poll(() => jira.settings.get(key)).toBe(JSON.stringify({ group: 'reporter', facets: ['s:In Development'] }));
	await expect(button(page, 'Remove In Development filter')).toBeVisible();
	await page.reload();
	await expect(heading(page)).toBeVisible();
	await expect(button(page, 'Remove In Development filter')).toBeVisible();
});

test('Minimization blocks named filters before checking access and lets the owner publish just the layout', async ({ page }) => {
	await page.route('**/api/privacy', route => route.fulfill({ json: { minimize: true } }));
	const { jira, writes } = await start(page, true, { ...initial(), facets: ['s:1'] });
	await expect(button(page, 'Remove Open filter')).toBeVisible();
	await button(page, 'Filter').click();
	await page.getByRole('option', { name: /^Type/ }).click();
	await page.getByRole('option', { name: /^Task/ }).click();
	await page.keyboard.press('Escape');
	let checks = 0;
	page.on('request', request => { if (request.url().endsWith('/api/3/filter/81')) checks++; });
	await button(page, 'More save options').click();
	await expect(page.getByText('Named filters stay personal.', { exact: false })).toBeVisible();
	await expect(button(page, 'Save for everyone with access')).toHaveCount(0);
	await expect(button(page, 'Save layout only for everyone with access')).toHaveCount(0);
	expect(checks).toBe(0);
	await page.keyboard.press('Escape');
	await changeGroup(page);
	await button(page, 'More save options').click();
	await button(page, 'Save layout only for everyone with access').click();
	await expect(page.getByText('Shared filters stay unchanged.', { exact: false })).toBeVisible();
	expect(writes).toEqual([]);
	await button(page, 'Save shared defaults').click();
	await expect(page.getByRole('dialog', { name: 'Save view settings' })).toHaveCount(0);
	expect(writes).toEqual([{ id: '81', revision: 'one', defaults: { mode: 'list', group: 'reporter', facets: ['s:1'] } }]);
	await expect(button(page, 'Remove Task filter')).toBeVisible();
	await button(page, 'Save for me').click();
	await expect.poll(() => jira.settings.get(key)).toBe(JSON.stringify({ facets: ['s:1', 't:Task'] }));
	expect(jira.writes).toEqual([]);
});

test('An owner can review a conflict and reapply edits to the new revision, preserving other defaults', async ({ page }) => {
	await page.route('**/api/privacy', route => route.fulfill({ json: { minimize: true } }));
	const { row, writes } = await start(page);
	await chooseStatus(page);
	await button(page, 'More save options').click();
	await button(page, 'Save for everyone with access').click();
	await expect(page.getByText('Filters · In Development')).toBeVisible();
	row.revision = 'newer';
	row.defaults.group = 'team';
	await button(page, 'Save shared defaults').click();
	await expect(page.getByRole('alert')).toContainText('view changed');
	await expect(page.getByText('Grouping · Team')).toBeVisible();
	await button(page, 'Reapply my edits to these defaults').click();
	await button(page, 'Save for everyone with access').click();
	expect(writes).toHaveLength(1);
	await button(page, 'Save shared defaults').click();
	await expect(button(page, 'Save for me')).toHaveCount(0);
	expect(writes[1]).toEqual({ id: '81', revision: 'newer', defaults: { mode: 'list', group: 'team', facets: ['s:2'] } });
});

test('A removed sidebar placement allows an owner to explicitly reapply a draft to empty defaults', async ({ page }) => {
	const { row, writes } = await start(page, true, {}, true);
	await changeGroup(page);
	await button(page, 'More save options').click();
	await button(page, 'Save for everyone with access').click();
	row.revision = null;
	await button(page, 'Save shared defaults').click();
	await expect(page.getByRole('alert')).toContainText('view changed');
	await button(page, 'Reapply my edits without shared defaults').click();
	expect(writes).toHaveLength(1);
	await button(page, 'Save for everyone with access').click();
	await button(page, 'Save shared defaults').click();
	await expect(button(page, 'Save for me')).toHaveCount(0);
	expect(writes[1]).toEqual({ id: '81', revision: null, defaults: { group: 'reporter' } });
});

test('OAuth keeps the complete personal quick filter on a built-in view in Jira, outside shared defaults', async ({ page }) => {
	await page.route('**/api/privacy', route => route.fulfill({ json: { minimize: true } }));
	const { jira, writes } = await start(page);
	await page.getByRole('navigation', { name: 'Sidebar' }).getByRole('button', { name: 'My issues' }).click();
	await expect(page.getByRole('heading', { name: 'My issues' })).toBeVisible();
	await chooseStatus(page);
	await button(page, 'Filter').click();
	await page.getByRole('option', { name: /^Assignee/ }).click();
	await page.getByRole('option', { name: /^Ann Lee/ }).click();
	await page.keyboard.press('Escape');
	const mine = 'demo.atlassian.net:jiro.settings.v1.view.mine';
	await expect.poll(() => jira.settings.get(mine)).toBe(JSON.stringify({ facets: ['s:2'], people: ['ann'] }));
	await page.reload();
	await expect(button(page, 'Remove In Development filter')).toBeVisible();
	await expect(button(page, 'Remove Ann Lee filter')).toBeVisible();
	await expect(page.locator('main [data-key]')).toHaveCount(1);
	expect(jira.settings.has(key)).toBe(false);
	expect(writes).toEqual([]);
});
