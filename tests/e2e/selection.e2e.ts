import { expect, test, type Page } from '@playwright/test';
import { fakeJira, signIn } from './jira.ts';

const row = (page: Page, n: number) => page.locator(`main [data-key="DEMO-${n}"]`);
const bar = (page: Page) => page.getByRole('toolbar', { name: 'Selected issues' });
const marked = (page: Page) => page.locator('main [data-key][aria-pressed=true]');

test('mark by hovering and pressing X, move the cursor independently, then edit only the marks', async ({ page }) => {
	const jira = await fakeJira(page);
	await signIn(page);
	await row(page, 1).hover();
	await page.keyboard.press('x');
	await row(page, 3).hover();
	await page.keyboard.press('x');
	await expect(bar(page)).toContainText('2 selected');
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
	await expect(bar(page)).toContainText('2 selected');
	// A hovered but unmarked issue is never included in the edit.
	await page.keyboard.press('p');
	await expect(page.getByPlaceholder('Priority of 2 issues…')).toBeVisible();
	await page.getByRole('option', { name: /High/ }).click();
	await expect.poll(() => jira.writes.map((w) => w.path).sort()).toEqual(['api/2/issue/DEMO-3', 'api/2/issue/DEMO-4']);
	await page.keyboard.press('Escape');
	await expect(bar(page)).toHaveCount(0);
	await expect(marked(page)).toHaveCount(0);
});

test('a restored row stays clickable and Escape or empty space clears the cursor and marks', async ({ page }) => {
	await fakeJira(page);
	await signIn(page);
	const first = row(page, 1);
	await first.click();
	await page.locator('aside [data-edit="priority"]').waitFor();
	await page.keyboard.press('Escape');
	await expect(first).toBeFocused();
	// In WebKit, losing focus between pointerdown and click could skip the row's contents.
	await first.locator('[data-mark]').click();
	await expect(first).toHaveAttribute('aria-pressed', 'true');
	await row(page, 2).locator('[data-mark]').click();
	await first.locator('[data-mark]').click();
	await expect(marked(page)).toHaveCount(1);
	await page.keyboard.press('Escape');
	await expect(marked(page)).toHaveCount(0);
	await expect(page.locator('main [data-key][aria-current]')).toHaveCount(0);
	await page.keyboard.press('ArrowDown');
	await page.keyboard.press('x');
	await expect(first).toHaveAttribute('aria-pressed', 'true');
	await page.locator('[data-issue-scroll="list"]').click({ position: { x: 30, y: 430 } });
	await expect(bar(page)).toHaveCount(0);
	await expect(page.locator('main [data-key][aria-current]')).toHaveCount(0);
	await row(page, 2).click();
	await expect(page).toHaveURL(/DEMO-2$/);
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
	const filter = page.getByRole('searchbox', { name: 'Find in view' });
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

test('detail navigation includes unrendered list rows but skips folded groups', async ({ page }) => {
	const jira = await fakeJira(page);
	const [open, , , , done] = jira.issues;
	jira.issues = [open, done];
	for (let n = 6; n <= 254; n++) jira.issues.push({ ...open, key: 'DEMO-' + n, id: String(1000 + n) });
	await signIn(page);
	await expect(page.getByRole('button', { name: /^Open 250/ })).toBeVisible();
	await expect(row(page, 254)).toHaveCount(0);
	await row(page, 1).click();
	await expect(page.getByText('1 / 250', { exact: true })).toBeVisible();
});

for (const layout of ['list', 'board']) {
	test(`back to a long ${layout} restores scroll and keeps it when clearing marks`, async ({ page }) => {
		const jira = await fakeJira(page);
		for (let n = 6; n <= 200; n++) jira.issues.push({ ...structuredClone(jira.issues[0]), key: `DEMO-${n}`, id: String(1000 + n) });
		await signIn(page);
		await row(page, 1).waitFor();
		if (layout === 'board') await page.keyboard.press('2');
		const list = page.locator(layout === 'list' ? '[data-issue-scroll=list]' : '[data-issue-scroll^="column-"]').filter({ has: page.locator('[data-key="DEMO-1"]') });
		await list.evaluate((s) => s.scrollTop = s.scrollHeight);
		const n = layout === 'list' ? 130 : 45;
		await row(page, n).hover();
		await page.keyboard.press('x');
		await page.keyboard.press('ArrowDown');
		const y = await list.evaluate((s) => s.scrollTop);
		expect(y).toBeGreaterThan(0);
		await page.keyboard.press('Enter');
		await expect(page).toHaveURL(new RegExp(`DEMO-${n + 1}$`));
		await page.keyboard.press('Escape');
		await expect(row(page, n + 1)).toBeFocused();
		await expect(row(page, n)).toHaveAttribute('aria-pressed', 'true');
		await expect.poll(() => list.evaluate((s) => s.scrollTop)).toBe(y);
		await page.keyboard.press('Escape');
		await expect(marked(page)).toHaveCount(0);
		await expect(row(page, n + 1)).toBeInViewport();
		expect(await list.evaluate((s) => s.scrollTop)).toBe(y);
		await row(page, n + 2).click();
		await expect(page).toHaveURL(new RegExp(`DEMO-${n + 2}$`));
	});
}

test('bulk label changes close the picker if a target drops out of the filter', async ({ page }) => {
	const jira = await fakeJira(page);
	jira.issues[1].fields.labels = ['frontend', 'export'];
	await signIn(page);
	await row(page, 2).waitFor();
	await page.getByRole('button', { name: 'Filter', exact: true }).click();
	await page.getByRole('option', { name: 'Labels' }).click();
	await page.getByRole('option', { name: /^frontend/ }).click();
	await page.getByRole('option', { name: /^export/ }).click();
	await page.keyboard.press('Escape');
	await row(page, 1).click({ modifiers: ['ControlOrMeta'] });
	await row(page, 2).click({ modifiers: ['ControlOrMeta'] });
	await page.keyboard.press('l');
	await page.getByRole('option', { name: 'frontend' }).click();
	await expect(row(page, 1)).toHaveCount(0);
	await expect(marked(page)).toHaveCount(1);
	await expect(page.getByPlaceholder('Add or remove labels…')).toHaveCount(0);
	await page.keyboard.press('l');
	await page.getByPlaceholder('Add or remove labels…').fill('extra');
	await page.getByRole('option', { name: /extra/ }).click();
	await expect.poll(() => jira.writes.filter((w) => w.body.fields?.labels?.includes('extra')).map((w) => w.path)).toEqual(['api/2/issue/DEMO-2']);
});

test('pickers compose with unsubmitted text and cannot save an earlier query', async ({ page }) => {
	const jira = await fakeJira(page);
	jira.filters = [{ id: '7', name: 'Everything', jql: 'project = DEMO' }, { id: '8', name: 'Other', jql: 'project = OPS' }];
	await signIn(page);
	await page.getByRole('button', { name: 'Search', exact: true }).click();
	const search = page.getByRole('searchbox', { name: 'Search Jira' });
	const assignee = page.getByRole('button', { name: 'Assignee', exact: true });
	await search.fill('demo-1');
	await assignee.click();
	await page.getByRole('option', { name: /^Me\b/ }).click();
	await page.keyboard.press('Escape');
	await expect(search).toHaveValue('DEMO-1');
	await page.getByRole('button', { name: 'Show JQL' }).click();
	await expect(search).toHaveValue('key = DEMO-1 AND assignee in (currentUser())');
	await search.fill('export');
	await expect(page.getByRole('button', { name: 'Save as view' })).toHaveCount(0);
	await page.locator('nav').getByRole('button', { name: 'Everything' }).click();
	await page.getByRole('button', { name: 'Edit view query' }).click();
	const filter = page.getByRole('searchbox', { name: 'View query' });
	await filter.fill('export');
	await assignee.click();
	await page.getByRole('option', { name: /^Me\b/ }).click();
	await page.keyboard.press('Escape');
	await expect(filter).toHaveValue('text ~ "export*" AND assignee in (currentUser())');
	await filter.fill('demo-2');
	await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
	await page.locator('nav').getByRole('button', { name: 'Other', exact: true }).click();
	await page.getByRole('button', { name: 'Edit view query' }).click();
	await expect(filter).toHaveValue('project = OPS');
	expect(jira.writes).toEqual([]);
});

test('an empty Scrum list still offers sprint planning', async ({ page }) => {
	const jira = await fakeJira(page);
	jira.scrum = true;
	jira.sprints = [{ id: 2, name: 'Planned', state: 'future' }];
	jira.issues = [];
	await signIn(page);
	await page.getByRole('button', { name: 'DEMO board' }).click();
	await page.getByRole('button', { name: 'Show list' }).click();
	await expect(page.getByRole('button', { name: /^Planned 0/ })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Create sprint' })).toBeVisible();
});

test('missing sprint access never promotes backlog issues to active cards', async ({ page }) => {
	const jira = await fakeJira(page);
	jira.scrum = true;
	await page.route(/\/board\/7\/sprint\?/, (route) => route.fulfill({ status: 403, json: { errorMessages: ['No access'] } }));
	await signIn(page);
	await page.getByRole('button', { name: 'DEMO board' }).click();
	await expect(page.getByText(/Sprint data unavailable/)).toBeVisible();
	await expect(page.locator('main [data-key]')).toHaveCount(0);
	await page.getByRole('button', { name: 'Show list' }).click();
	await expect(row(page, 1)).toBeVisible();
	await expect(page.getByRole('button', { name: 'Create sprint' })).toHaveCount(0);
});

test('timeline details step through expanded rows in their displayed order', async ({ page }) => {
	await fakeJira(page);
	await signIn(page);
	await row(page, 2).waitFor();
	await page.keyboard.press('4');
	await page.getByRole('button', { name: /No dates/ }).click();
	await row(page, 2).click();
	await page.getByRole('button', { name: 'Next issue' }).click();
	await expect(page).toHaveURL(/DEMO-1$/);
	await page.keyboard.press('k');
	await expect(page).toHaveURL(/DEMO-2$/);
});
