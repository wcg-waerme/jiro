import { expect, test, type Page } from '@playwright/test';
import { fakeJira, signIn } from './jira.ts';

const row = (page: Page, n: number) => page.locator(`main [data-key="DEMO-${n}"]`);
const display = (page: Page) => page.getByRole('button', { name: 'Display', exact: true });
const keys = (page: Page) => page.locator('main [data-key]').evaluateAll((els) => els.map((el) => el.getAttribute('data-key')));

test('board respects a custom order in cards and details without writing a rank', async ({ page }) => {
	const jira = await fakeJira(page);
	jira.filters = [{ id: '7', name: 'Ranked', jql: 'project = DEMO ORDER BY Rank ASC' }];
	await signIn(page);
	await page.locator('nav').getByRole('button', { name: 'Ranked' }).click();
	await expect(page).toHaveURL(/\/f-7$/);
	await row(page, 1).waitFor();
	await page.keyboard.press('2');
	await display(page).click();
	await page.getByLabel('Ordering').selectOption('updated');
	await page.keyboard.press('Escape');
	const sorted = ['DEMO-2', 'DEMO-1', 'DEMO-4', 'DEMO-3', 'DEMO-5'];
	await expect.poll(() => keys(page)).toEqual(sorted);
	await row(page, 1).dragTo(row(page, 2), { targetPosition: { x: 20, y: 3 } });
	await row(page, 2).click();
	await expect(page).toHaveURL(/DEMO-2$/);
	await page.keyboard.press('j');
	await expect(page).toHaveURL(/DEMO-1$/);
	expect(jira.writes).toEqual([]);
});

test('a cached workflow still offers board drop targets, and a cancelled move never writes a rank', async ({ page }) => {
	const jira = await fakeJira(page);
	jira.resolve = true;
	jira.filters = [{ id: '7', name: 'Ranked', jql: 'project = DEMO ORDER BY Rank ASC' }];
	await signIn(page);
	await page.locator('nav').getByRole('button', { name: 'Ranked' }).click();
	await expect(page).toHaveURL(/\/f-7$/);
	await row(page, 1).click();
	await page.locator('aside [data-status-button]').click();
	await expect(page.getByRole('option', { name: /Done/ })).toBeVisible();
	await page.keyboard.press('Escape');
	await page.getByRole('button', { name: 'Back to list' }).click();
	await row(page, 1).waitFor();
	await page.keyboard.press('2');
	await row(page, 1).dragTo(row(page, 5), { steps: 8 });
	const form = page.getByRole('dialog').filter({ has: page.getByLabel('Resolution') });
	await form.getByRole('button', { name: 'Cancel' }).click();
	await expect(form).toBeHidden();
	await expect(page.locator('section[aria-label="Open"] [data-key="DEMO-1"]')).toBeVisible();
	expect(jira.writes.filter((w) => w.path === 'agile/1.0/issue/rank')).toEqual([]);
});

test('the board scrolls between columns, never sideways inside a card on a narrow phone', async ({ page }) => {
	await page.setViewportSize({ width: 347, height: 525 });
	const jira = await fakeJira(page);
	jira.issues[0].fields.summary = 'A'.repeat(180);
	jira.issues[0].fields.labels = ['A'.repeat(90), 'B'.repeat(90)];
	await signIn(page);
	await row(page, 1).waitFor();
	await display(page).click();
	await page.getByRole('button', { name: 'Board', exact: true }).click();
	await page.keyboard.press('Escape');
	const board = page.locator('main [data-issue-scroll=board]');
	await expect(board).toBeVisible();
	expect(await board.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
	expect(await board.locator('[data-issue-scroll]').evaluateAll((cols) => cols.every((c) => c.scrollWidth <= c.clientWidth))).toBe(true);
	expect(await row(page, 1).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
	// A mounted but closed navigation sheet must not eat the Duo's keyboard shortcuts.
	await expect(page.getByRole('dialog')).toHaveCount(0);
	await page.keyboard.press('1');
	await expect(board).toHaveCount(0);
	await page.keyboard.press('2');
	await expect(board).toBeVisible();
});

test('hierarchy uses matched parents across types and keeps undated timeline children with their parents', async ({ page }) => {
	const jira = await fakeJira(page);
	Object.assign(jira.issues[0].fields, { parent: { key: 'DEMO-4' } });
	Object.assign(jira.issues[1].fields, { parent: { key: 'DEMO-1' } });
	await signIn(page);
	await row(page, 1).waitFor();
	await display(page).click();
	const menu = page.getByRole('dialog', { name: 'Display' });
	await menu.getByLabel('Grouping').selectOption('none');
	await menu.getByLabel('Ordering').selectOption('key');
	await menu.getByLabel('Direction').selectOption('asc');
	await menu.getByLabel('Show hierarchy').check();
	const tree = ['DEMO-3', 'DEMO-4', 'DEMO-1', 'DEMO-2', 'DEMO-5'];
	await expect.poll(() => keys(page)).toEqual(tree);
	await expect(row(page, 1)).toHaveAttribute('data-depth', '1');
	await expect(row(page, 2)).toHaveAttribute('data-depth', '2');
	await menu.getByRole('button', { name: 'Timeline' }).click();
	await expect(page.locator('[data-issue-scroll=timeline]')).toBeVisible();
	await expect.poll(() => keys(page)).toEqual(tree);
	await expect(row(page, 2).getByTitle('Nov 25 – Dec 1')).toBeVisible();
	await menu.getByRole('button', { name: 'List' }).click();
	await page.keyboard.press('Escape');
	await page.keyboard.press('/');
	await page.getByPlaceholder('Filter key, title…').fill('export');
	await expect.poll(() => keys(page)).toEqual(['DEMO-2']);
	await expect(row(page, 2)).toHaveAttribute('data-depth', '0');
	expect(jira.writes).toEqual([]);
});

test('each list group and board column has its own subgroups, with no duplicated issues or stored layout', async ({ page }) => {
	const jira = await fakeJira(page);
	await signIn(page);
	await row(page, 1).waitFor();
	await display(page).click();
	const menu = page.getByRole('dialog', { name: 'Display' });
	await menu.getByLabel('Subgroup').selectOption('type');
	const list = page.locator('[data-issue-scroll=list]');
	await expect(list.locator('[data-subgroup]')).toHaveCount(4);
	await menu.getByRole('button', { name: 'Board', exact: true }).click();
	await menu.getByLabel('Subgroup').selectOption('assignee');
	await expect(page.locator('section[aria-label="Open"] [data-subgroup]')).toHaveText(/Egor Tester\s*2/);
	await expect(page.locator('section[aria-label="In Development"] [data-subgroup]')).toHaveCount(2);
	await menu.getByLabel('Ordering').selectOption('due');
	await menu.getByLabel('Direction').selectOption('desc');
	await expect.poll(() => keys(page)).toEqual(['DEMO-2', 'DEMO-1', 'DEMO-3', 'DEMO-4', 'DEMO-5']);
	await page.keyboard.press('Escape');
	await page.reload();
	await expect(page.locator('[data-issue-scroll=board]')).toBeVisible();
	await expect(page.locator('[data-subgroup]')).toHaveCount(0);
	await expect.poll(() => keys(page)).toEqual(['DEMO-1', 'DEMO-2', 'DEMO-3', 'DEMO-4', 'DEMO-5']);
	expect(jira.writes).toEqual([]);
});
