import { expect, test, type Page } from '@playwright/test';
import { fakeJira, signIn } from './jira.ts';

const site = 'demo.atlassian.net';
const key = site + ':jiro.settings.v1';
const section = (page: Page, name: string) => page.getByRole('navigation', { name: 'Sidebar' })
	.getByRole('region', { name, exact: true });
const rows = (page: Page, name = 'Views') => section(page, name).getByRole('button', { name: /^(Alpha|Zulu)$/ });
const grip = (page: Page) => section(page, 'Views').getByRole('group', { name: 'Zulu', exact: true })
	.getByRole('button', { name: 'Reorder or open actions' });

async function start(page: Page, settings = new Map<string, string>()) {
	const jira = await fakeJira(page);
	jira.settings = settings;
	jira.filters = [{ id: '7', name: 'Zulu', jql: 'project = DEMO' }, { id: '8', name: 'Alpha', jql: 'project = DEMO' }];
	jira.favoriteFilters = new Set(['7', '8']);
	await signIn(page);
	return jira;
}

test('reordering Views by drag or keyboard stays private and independent of Favorites', async ({ page, browser }) => {
	const jira = await start(page);
	const order = () => JSON.parse(jira.settings.get(key) ?? '{}').ViewsOrder;
	await expect(rows(page)).toHaveText(['Alpha', 'Zulu']);
	await expect(rows(page, 'Favorites')).toHaveText(['Alpha', 'Zulu']);
	await grip(page).dragTo(rows(page, 'Favorites').first());
	expect(jira.settings.has(key)).toBe(false);
	await grip(page).dragTo(rows(page).first());
	await expect(rows(page)).toHaveText(['Zulu', 'Alpha']);
	await expect(rows(page, 'Favorites')).toHaveText(['Alpha', 'Zulu']);
	await expect.poll(order).toEqual(['f-7', 'f-8']);
	const other = await browser.newPage();
	try {
		await start(other, jira.settings);
		await expect(rows(other)).toHaveText(['Zulu', 'Alpha']);
		await rows(other).first().press('Alt+ArrowDown');
		await expect(rows(other)).toHaveText(['Alpha', 'Zulu']);
		await expect.poll(order).toEqual(['f-8', 'f-7']);
	} finally {
		await other.close();
	}
	await page.reload();
	await expect(rows(page)).toHaveText(['Alpha', 'Zulu']);
	await section(page, 'Views').getByRole('button', { name: 'Views', exact: true }).click({ button: 'right' });
	page.once('dialog', (dialog) => dialog.accept());
	await page.getByRole('option', { name: 'Reset personal order…' }).click();
	await expect.poll(order).toBeUndefined();
	expect(jira.writes).toEqual([]);
});

test('each of Boards and Spaces keeps its own manual order on reload', async ({ page }) => {
	const jira = await fakeJira(page);
	jira.issues[0].fields.project = { key: 'OPS', name: 'Operations', projectTypeKey: 'software' };
	await page.route('**/agile/1.0/board?*', (route) => route.fulfill({ json: { isLast: true, values: [
		{ id: 7, name: 'Demo board', type: 'kanban' }, { id: 8, name: 'Operations board', type: 'kanban' }
	] } }));
	await page.route('**/agile/1.0/board/8/configuration', (route) => route.fulfill({ json: { filter: { id: '70' }, columnConfig: { columns: [] } } }));
	await signIn(page);
	const boards = section(page, 'Boards').locator('[data-rank]');
	const spaces = section(page, 'Spaces').locator('[data-rank]');
	await expect(boards).toHaveCount(2);
	await expect(spaces).toHaveCount(2);
	await boards.last().getByRole('button', { name: /Operations board/ }).click({ button: 'right' });
	await page.getByRole('option', { name: 'Move up' }).click();
	await spaces.last().getByRole('button', { name: /Operations/ }).press('Alt+ArrowUp');
	await expect.poll(() => JSON.parse(jira.settings.get(key) ?? '{}')).toMatchObject({
		Boards: 'personal', BoardsOrder: ['b-8', 'b-7'], Spaces: 'personal', SpacesOrder: ['p-OPS', 'p-DEMO']
	});
	await page.reload();
	await expect(boards.first()).toHaveAttribute('data-rank', 'b-8');
	await expect(spaces.first()).toHaveAttribute('data-rank', 'p-OPS');
});

test.describe('Personal order on touch', () => {
	test.use({ hasTouch: true, isMobile: true, viewport: { width: 382, height: 580 }, reducedMotion: 'reduce' });

	test('tapping a handle offers movement without opening the view', async ({ page }) => {
		const jira = await start(page, new Map([[key, JSON.stringify({ Views: 'personal' })]]));
		await page.getByRole('button', { name: 'Menu', exact: true }).tap();
		await grip(page).tap();
		await page.getByRole('option', { name: 'Move up' }).tap();
		await expect(rows(page)).toHaveText(['Zulu', 'Alpha']);
		await expect.poll(() => JSON.parse(jira.settings.get(key)!).ViewsOrder).toEqual(['f-7', 'f-8']);
		await expect(section(page, 'Views')).toBeVisible();
	});
});
