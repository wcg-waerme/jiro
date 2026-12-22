import { expect, test, type Page } from '@playwright/test';
import { fakeJira, signIn } from './jira.ts';

const site = 'demo.atlassian.net';
const profileKey = site + ':jiro.settings.v1';
const settings = (page: Page) => page.getByRole('dialog', { name: 'Personal settings' });
const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const workspace = (page: Page) => sidebar(page).getByRole('button', { name: 'demo', exact: true });
const inbox = (page: Page) => page.getByRole('button', { name: 'Inbox', exact: true });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
async function openSettings(page: Page) {
	await workspace(page).click();
	await button(page, 'Personal settings').click();
	await expect(settings(page)).toBeVisible();
	return settings(page);
}
async function start(page: Page, preferences = new Map<string, string>()) {
	await page.clock.setFixedTime(new Date('2026-12-05T12:00:00Z'));
	const jira = await fakeJira(page);
	jira.settings = preferences;
	// Explicitly private Cloud filters keep syncing personal changes immediately.
	jira.filters = [
		{ id: '7', name: 'Zulu', jql: 'project = DEMO' }, { id: '8', name: 'Alpha', jql: 'project = DEMO' }
	].map((f) => ({ ...f, sharePermissions: [], editPermissions: [] }));
	jira.favoriteFilters = new Set(['7', '8']);
	jira.favoritePreferences.set(site, '[["","*","f-7","f-8"]]');
	await signIn(page);
	return jira;
}

test('Personal settings preserve manual order and sync separate sidebar, layout and Inbox choices across browsers', async ({ page, browser }) => {
	const jira = await start(page);
	const rows = (p: Page, name: string) => sidebar(p).getByRole('region', { name, exact: true }).getByRole('button', { name: /^(Alpha|Zulu)$/ });
	await expect(rows(page, 'Favorites')).toHaveText(['Zulu', 'Alpha']);
	await rows(page, 'Views').last().click();
	await expect(page.getByRole('heading', { name: 'Zulu' })).toBeVisible();
	const menu = await openSettings(page);
	await menu.getByLabel('Sort Favorites').selectOption('name');
	await menu.getByLabel('Sort Views').selectOption('used');
	await menu.getByLabel('Sort Boards').selectOption('changed');
	await menu.getByLabel('Sort Spaces').selectOption('changed');
	await expect(rows(page, 'Favorites')).toHaveText(['Alpha', 'Zulu']);
	await expect(rows(page, 'Views')).toHaveText(['Zulu', 'Alpha']);
	await menu.getByRole('button', { name: 'Inbox settings', exact: true }).click();
	await menu.getByLabel('Badge count').selectOption('priority');
	await menu.getByLabel('Show unread first').check();
	await menu.getByRole('button', { name: 'Comments', exact: true }).click();
	await expect(menu.getByRole('status')).toContainText('Display options and manual unread marks sync');
	await page.keyboard.press('Escape');
	await expect(menu).toHaveCount(0);
	await expect(workspace(page)).toBeFocused();
	await button(page, 'Display').click();
	const display = page.getByRole('dialog', { name: 'Display' });
	await display.getByLabel('Grouping').selectOption('reporter');
	await display.getByLabel('Subgroup').selectOption('project');
	await display.getByLabel('Nest child issues').check();
	await display.getByLabel('Show issues outside filters').check();
	await expect(display.getByRole('status')).toContainText('Display options sync');
	await page.keyboard.press('Escape');
	await inbox(page).click();
	await button(page, 'Mark DEMO-1 unread').click();
	await expect.poll(() => jira.settings.get(profileKey + '.unread')).toContain('DEMO-1');
	const other = await browser.newPage();
	try {
		await start(other, jira.settings);
		await expect(rows(other, 'Favorites')).toHaveText(['Alpha', 'Zulu']);
		await expect(rows(other, 'Views')).toHaveText(['Zulu', 'Alpha']);
		const menu = await openSettings(other);
		await expect(menu.getByLabel('Sort Spaces')).toHaveValue('changed');
		await expect(menu.getByLabel('Sort Boards')).toHaveValue('changed');
		await menu.getByLabel('Sort Favorites').selectOption('personal');
		await expect(rows(other, 'Favorites')).toHaveText(['Zulu', 'Alpha']);
		await menu.getByRole('button', { name: 'Inbox settings', exact: true }).click();
		await expect(menu.getByLabel('Badge count')).toHaveValue('priority');
		await expect(menu.getByLabel('Show unread first')).toBeChecked();
		await expect(menu.getByRole('button', { name: 'Comments', exact: true })).toHaveAttribute('aria-pressed', 'true');
		await other.keyboard.press('Escape');
		await rows(other, 'Views').first().click();
		await button(other, 'Display').click();
		const display = other.getByRole('dialog', { name: 'Display' });
		await expect(display.getByLabel('Grouping')).toHaveValue('reporter');
		await expect(display.getByLabel('Subgroup')).toHaveValue('project');
		await expect(display.getByLabel('Show issues outside filters')).toBeChecked();
		await other.keyboard.press('Escape');
		await inbox(other).click();
		await button(other, 'Mark DEMO-1 read').click();
		await expect.poll(() => jira.settings.get(profileKey + '.unread')).toBe('-');
	} finally {
		await other.close();
	}
	await page.reload();
	await expect(button(page, 'Mark DEMO-1 unread')).toBeVisible();
	await expect(rows(page, 'Favorites')).toHaveText(['Zulu', 'Alpha']);
	expect(jira.favoritePreferences.get(site)).toBe('[["","*","f-7","f-8"]]');
	expect(JSON.stringify([...jira.settings])).not.toMatch(/Zulu|Alpha|project =|Looks good|Login button|Egor|Ann Lee/);
	expect(jira.writes).toEqual([]);
});

test('Personal settings retry merges rapid edits after a refused write, leaving other preferences intact', async ({ page }) => {
	const jira = await start(page);
	const menu = await openSettings(page);
	const path = '**/api/3/mypreferences?key=jiro.settings.v1';
	await page.route(path, (route) => route.request().method() === 'PUT' ? route.fulfill({ status: 403 }) : route.fallback());
	await menu.getByLabel('Sort Spaces').selectOption('changed');
	await expect(menu.getByRole('alert')).toContainText('403');
	expect(jira.settings.has(profileKey)).toBe(false);
	jira.settings.set(profileKey, JSON.stringify({ Boards: 'used' }));
	await page.unroute(path);
	await menu.getByRole('button', { name: 'Retry' }).click();
	await menu.getByLabel('Sort Views').selectOption('used');
	await expect(menu.getByRole('status')).toContainText('Changes sync');
	await expect(menu.getByLabel('Sort Boards')).toHaveValue('used');
	expect(JSON.parse(jira.settings.get(profileKey)!)).toMatchObject({ Views: 'used', Spaces: 'changed', Boards: 'used' });
});

test.describe('Personal settings on touch', () => {
	test.use({ hasTouch: true, isMobile: true, viewport: { width: 382, height: 580 }, reducedMotion: 'reduce' });
	test('the workspace menu opens a settings sheet with usable sort and Inbox controls', async ({ page }) => {
		await start(page);
		await button(page, 'Menu').tap();
		await workspace(page).tap();
		await button(page, 'Personal settings').tap();
		const menu = settings(page);
		await menu.getByLabel('Sort Views').selectOption('used');
		await menu.getByRole('button', { name: 'Inbox settings', exact: true }).tap();
		await menu.getByLabel('Enable priority inbox').uncheck();
		await expect(menu.getByLabel('Badge count')).toHaveCount(0);
		await expect(menu.getByRole('status')).toContainText('Display options and manual unread marks sync');
		expect(await menu.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
		await menu.getByRole('button', { name: 'Close settings' }).tap();
		await expect(menu).toHaveCount(0);
		await expect(workspace(page)).toBeVisible();
	});
});
