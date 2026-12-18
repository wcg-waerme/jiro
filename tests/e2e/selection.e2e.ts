import { expect, test, type Page } from '@playwright/test';
import { fakeJira, signIn } from './jira.ts';

const row = (page: Page, n: number) => page.locator(`main [data-key="DEMO-${n}"]`);
const bar = (page: Page) => page.getByRole('toolbar', { name: 'Marked issues' });
const marked = (page: Page) => page.locator('main [data-key][aria-pressed=true]');

test('mark by hovering and pressing X, move the cursor independently, then edit only the marks', async ({ page }) => {
	const jira = await fakeJira(page);
	await signIn(page);
	await row(page, 1).hover();
	await page.keyboard.press('x');
	await row(page, 3).hover();
	await page.keyboard.press('x');
	await expect(bar(page)).toContainText('2 marked');
	await expect(row(page, 1).locator('[data-mark] svg')).toBeVisible();
	await expect(row(page, 3)).toHaveAttribute('aria-current', 'true');
	await expect(row(page, 3)).toHaveAttribute('aria-pressed', 'true');
	// Leave the pointer parked on row 3. The next X follows the keyboard.
	await page.keyboard.press('ArrowDown');
	await expect(row(page, 4)).toHaveAttribute('aria-current', 'true');
	await expect(marked(page)).toHaveCount(2);
	await page.keyboard.press('x');
	await expect(row(page, 4)).toHaveAttribute('aria-pressed', 'true');
	await row(page, 1).hover();
	await page.keyboard.press('x');
	await expect(row(page, 1)).toHaveAttribute('aria-pressed', 'false');
	await expect(bar(page)).toContainText('2 marked');
	// A hovered but unmarked issue is never included in the edit.
	await page.keyboard.press('p');
	await expect(page.getByPlaceholder('Priority of 2 issues…')).toBeVisible();
	await page.getByRole('option', { name: /High/ }).click();
	await expect.poll(() => jira.writes.map((w) => w.path).sort()).toEqual(['api/2/issue/DEMO-3', 'api/2/issue/DEMO-4']);
	await page.keyboard.press('Escape');
	await expect(bar(page)).toHaveCount(0);
	await expect(marked(page)).toHaveCount(0);
});

test('saved filters show all matches and dropping a row from the results drops its mark', async ({ page }) => {
	const jira = await fakeJira(page);
	jira.filters = [{ id: '7', name: 'All tickets', jql: 'project = DEMO' }];
	await signIn(page);
	await page.locator('nav').getByRole('button', { name: 'All tickets' }).click();
	await row(page, 3).hover(); // Assigned to someone else.
	await page.keyboard.press('x');
	await row(page, 2).locator('[data-mark]').click();
	await expect(marked(page)).toHaveCount(2);
	await page.keyboard.press('/');
	const filter = page.getByPlaceholder('Filter key, title…');
	await filter.fill('export');
	await expect(marked(page)).toHaveCount(1);
	await expect(row(page, 2)).toHaveAttribute('aria-pressed', 'true');
	await filter.press('x'); // In a text input this types a letter.
	await expect(filter).toHaveValue('exportx');
	await expect(bar(page)).toHaveCount(0);
	await filter.fill('');
	await expect(marked(page)).toHaveCount(0);
});

test('board and timeline use the same marks, scoped to visible rows in the current layout', async ({ page }) => {
	await fakeJira(page);
	await signIn(page);
	await row(page, 1).waitFor();
	await page.keyboard.press('2');
	await page.locator('section[aria-label="Open"]').waitFor();
	await row(page, 2).hover();
	await page.keyboard.press('x');
	await expect(row(page, 2)).toHaveAttribute('aria-pressed', 'true');
	await page.keyboard.press('4');
	await expect(page.getByRole('button', { name: /No dates/ })).toBeVisible();
	await expect(marked(page)).toHaveCount(0);
	await row(page, 2).hover();
	await page.keyboard.press('x');
	await page.getByRole('button', { name: /No dates/ }).click();
	await row(page, 3).click({ modifiers: ['Shift'] });
	await expect(marked(page)).toHaveCount(3); // Dated 2, then undated 1 and 3.
	await page.getByRole('button', { name: /No dates/ }).click();
	await expect(marked(page)).toHaveCount(1);
	await expect(row(page, 2)).toHaveAttribute('aria-pressed', 'true');
});

test('marked status changes ask for matching required fields once and apply to both issues', async ({ page }) => {
	const jira = await fakeJira(page);
	jira.resolve = true;
	await signIn(page);
	await row(page, 1).click({ modifiers: ['ControlOrMeta'] });
	await row(page, 2).click({ modifiers: ['ControlOrMeta'] });
	await row(page, 3).hover();
	await page.keyboard.press('s');
	await expect(page.getByPlaceholder('Move 2 issues to…')).toBeVisible();
	await page.getByRole('option', { name: /Done/ }).click();
	const form = page.getByRole('dialog').filter({ has: page.getByLabel('Resolution') });
	await form.getByLabel('Resolution').selectOption({ label: 'Done' });
	await form.getByRole('button', { name: 'Move' }).click();
	await expect.poll(() => jira.writes.filter((w) => w.body.fields?.resolution?.id === '1').map((w) => w.path).sort()).toEqual([
		'api/2/issue/DEMO-1/transitions', 'api/2/issue/DEMO-2/transitions'
	]);
	await expect(form).toBeHidden();
});

test('sprint moves work from the keyboard menu and the bulk toolbar without dragging', async ({ page }) => {
	const jira = await fakeJira(page);
	jira.scrum = true;
	jira.sprints = [{ id: 2, name: 'Planned', state: 'future' }];
	await signIn(page);
	await page.getByRole('button', { name: 'DEMO board' }).click();
	await page.getByRole('button', { name: 'Display' }).click();
	await page.getByRole('button', { name: 'List', exact: true }).click();
	await page.keyboard.press('Escape');
	await expect(page.getByRole('button', { name: /^Planned 0/ })).toBeVisible();
	await row(page, 1).hover();
	await page.keyboard.press('Shift+F10');
	await page.getByRole('option', { name: 'Move to sprint…' }).click();
	await page.getByRole('option', { name: /Planned/ }).click();
	await expect.poll(() => jira.writes.at(-1)).toMatchObject({ path: 'agile/1.0/sprint/2/issue', body: { issues: ['DEMO-1'] } });
	await row(page, 2).click({ modifiers: ['ControlOrMeta'] });
	await row(page, 4).click({ modifiers: ['ControlOrMeta'] });
	await bar(page).getByRole('button', { name: 'Sprint' }).click();
	await page.getByRole('option', { name: /Planned/ }).click();
	await expect.poll(() => jira.writes.filter((w) => w.path === 'agile/1.0/sprint/2/issue').flatMap((w) => w.body.issues).sort()).toEqual(['DEMO-1', 'DEMO-2', 'DEMO-4']);
});

test('back to a long list restores scroll, focus and marks', async ({ page }) => {
	const jira = await fakeJira(page);
	for (let n = 6; n <= 60; n++) jira.issues.push({ ...structuredClone(jira.issues[0]), key: `DEMO-${n}`, id: String(1000 + n) });
	await signIn(page);
	const list = page.locator('[data-issue-scroll=list]');
	await row(page, 32).hover();
	await page.keyboard.press('x');
	await page.keyboard.press('ArrowDown');
	const y = await list.evaluate((s) => s.scrollTop);
	expect(y).toBeGreaterThan(0);
	await page.keyboard.press('Enter');
	await expect(page).toHaveURL(/DEMO-33$/);
	await page.keyboard.press('Escape');
	await expect(row(page, 33)).toBeFocused();
	await expect(row(page, 32)).toHaveAttribute('aria-pressed', 'true');
	await expect.poll(() => list.evaluate((s) => s.scrollTop)).toBe(y);
});
