import { expect, test, type Page } from '@playwright/test';
import { fakeJira, signIn } from './jira.ts';

const row = (page: Page, n: number) => page.locator(`main [data-key="DEMO-${n}"]`);
const display = (page: Page) => page.getByRole('button', { name: 'Display', exact: true });
const keys = (page: Page) => page.locator('main [data-key]').evaluateAll((els) => els.map((el) => el.getAttribute('data-key')));

test('Status controls the icon in every layout and My issues can explicitly show Assignee', async ({ page }) => {
	await fakeJira(page);
	await signIn(page);
	const ticket = row(page, 1);
	await expect(ticket.locator('[data-status]')).toBeVisible();
	await expect(ticket.locator('[data-prop="assignee"]')).toHaveCount(0);
	await display(page).click();
	const menu = page.getByRole('dialog', { name: 'Display' });
	await menu.getByRole('button', { name: 'Assignee', exact: true }).click();
	for (const layout of ['List', 'Board', 'Timeline']) {
		await menu.getByRole('button', { name: layout, exact: true }).click();
		// DEMO-2 has a date, so it remains visible on the timeline.
		const dated = row(page, 2);
		await expect(dated.locator('[data-prop="assignee"]')).toBeVisible();
		const status = menu.getByRole('button', { name: 'Status', exact: true });
		await expect(status).toHaveAttribute('aria-pressed', 'true');
		await expect(dated.locator('[data-status] svg')).toHaveCount(1);
		await expect(dated.getByText('Open', { exact: true })).toHaveCount(0);
		await status.click();
		await expect(dated.locator('[data-status]')).toHaveCount(0);
		await status.click();
	}
});

test('outside parents and children are read-only context for a filtered match', async ({ page }) => {
	const jira = await fakeJira(page);
	Object.assign(jira.issues[0].fields, { parent: { key: 'OTHER-9', fields: { summary: 'Cross-space parent' } } });
	Object.assign(jira.issues[2].fields, { parent: { key: 'DEMO-1' } });
	await signIn(page);
	await row(page, 1).waitFor();
	await page.keyboard.press('/');
	await page.getByRole('searchbox', { name: 'Find in view' }).fill('login');
	await display(page).click();
	const menu = page.getByRole('dialog', { name: 'Display' });
	const outside = menu.getByLabel('Show issues outside filters');
	await expect(outside).toHaveCount(0);
	await menu.getByLabel('Nest child issues').check();
	await expect(outside).not.toBeChecked();
	await outside.check();
	for (const layout of ['List', 'Timeline', 'Board']) {
		await menu.getByRole('button', { name: layout, exact: true }).click();
		await expect(page.locator('[data-context-key="OTHER-9"]')).toContainText('Cross-space parent');
		await expect(page.locator('[data-context-key="DEMO-3"]')).toHaveAttribute('data-depth', '2');
		await expect(row(page, 1)).toHaveAttribute('data-depth', '1');
		await expect.poll(() => keys(page)).toEqual(['DEMO-1']);
		await expect(page.locator('[data-context-key] :is(button, [data-mark], [data-prop]), [data-context-key][draggable=true]')).toHaveCount(0);
	}
	await page.keyboard.press('Escape');
	await page.locator('[data-context-key="DEMO-3"]').click({ modifiers: ['ControlOrMeta'] });
	await expect(page.getByRole('toolbar', { name: 'Selected issues' })).toHaveCount(0);
	await expect(page).not.toHaveURL(/DEMO-3$/);
	expect(jira.writes).toEqual([]);
});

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
	await menu.getByLabel('Nest child issues').check();
	const tree = ['DEMO-3', 'DEMO-4', 'DEMO-1', 'DEMO-2', 'DEMO-5'];
	await expect.poll(() => keys(page)).toEqual(tree);
	await expect(row(page, 1)).toHaveAttribute('data-depth', '1');
	await expect(row(page, 2)).toHaveAttribute('data-depth', '2');
	const positions = await Promise.all([4, 1, 2].map(async (n) => ({
		title: (await row(page, n).getByText(jira.issues[n - 1].fields.summary, { exact: true }).boundingBox())!.x,
		status: (await row(page, n).locator('[data-status]').boundingBox())!.x
	})));
	expect(new Set(positions.map((p) => p.status)).size).toBe(1);
	expect(positions[1].title).toBeGreaterThan(positions[0].title);
	expect(positions[2].title).toBeGreaterThan(positions[1].title);
	await menu.getByRole('button', { name: 'Timeline' }).click();
	await expect(page.locator('[data-issue-scroll=timeline]')).toBeVisible();
	await expect.poll(() => keys(page)).toEqual(tree);
	await expect(row(page, 2).getByTitle('Nov 25 – Dec 1')).toBeVisible();
	await page.keyboard.press('Escape');
	const branch = page.getByRole('button', { name: 'Children of DEMO-1' });
	await branch.click();
	await expect(branch).toHaveAttribute('aria-expanded', 'false');
	await expect.poll(() => keys(page)).toEqual(tree.filter((k) => k !== 'DEMO-2'));
	await row(page, 1).click();
	await page.getByRole('button', { name: 'Next issue' }).click();
	await expect(page).toHaveURL(/DEMO-5$/);
	await page.getByRole('button', { name: 'Back to list' }).click();
	await display(page).click();
	await menu.getByRole('button', { name: 'List' }).click();
	await page.keyboard.press('Escape');
	await expect(row(page, 2)).toHaveCount(0);
	await branch.click();
	await expect.poll(() => keys(page)).toEqual(tree);
	await page.keyboard.press('/');
	await page.getByRole('searchbox', { name: 'Find in view' }).fill('export');
	await expect.poll(() => keys(page)).toEqual(['DEMO-2']);
	await expect(row(page, 2)).toHaveAttribute('data-depth', '0');
	expect(jira.writes).toEqual([]);
});

test('list and board keep distinct subgroups and a shared order in the personal layout', async ({ page }) => {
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
	await expect(menu.getByRole('status')).toContainText('Display options sync');
	await page.keyboard.press('Escape');
	await page.reload();
	await expect(page.locator('[data-issue-scroll=board]')).toBeVisible();
	await expect(page.locator('section[aria-label="Open"] [data-subgroup]')).toHaveText(/Egor Tester\s*2/);
	await expect.poll(() => keys(page)).toEqual(['DEMO-2', 'DEMO-1', 'DEMO-3', 'DEMO-4', 'DEMO-5']);
	await display(page).click();
	await menu.getByRole('button', { name: 'List', exact: true }).click();
	await expect(menu.getByLabel('Subgroup')).toHaveValue('type');
	await expect(list.locator('[data-subgroup]')).toHaveCount(4);
	expect(jira.settingsWrites.length).toBeGreaterThan(0);
	expect(jira.writes).toEqual([]);
});
