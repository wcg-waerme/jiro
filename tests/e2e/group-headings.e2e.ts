import { expect, test } from '@playwright/test';
import { fakeJira, signIn } from './jira.ts';

test('group and subgroup headings show the matching Jira icons across layouts', async ({ page }) => {
	const jira = await fakeJira(page);
	const [task, bug] = jira.issues.map((i) => i.fields.issuetype);
	// A different type heads the tree when outside parents are shown.
	Object.assign(jira.issues[0].fields, { parent: { key: 'OTHER-9', fields: { summary: 'Parent', issuetype: bug } } });
	await signIn(page);
	await page.locator('main [data-key="DEMO-1"]').waitFor();
	await page.getByRole('button', { name: 'Display', exact: true }).click();
	const menu = page.getByRole('dialog', { name: 'Display' });
	await menu.getByLabel('Nest child issues').check();
	await menu.getByLabel('Show issues outside filters').check();
	await menu.getByLabel('Grouping').selectOption('type');
	await menu.getByLabel('Subgroup').selectOption('reporter');
	for (const layout of ['List', 'Timeline']) {
		await menu.getByRole('button', { name: layout, exact: true }).click();
		const view = page.locator(`[data-issue-scroll="${layout.toLowerCase()}"]`);
		await expect(view.locator('[data-context-key="OTHER-9"]')).toBeVisible();
		const heading = view.getByRole('button', { name: 'Task 3', exact: true });
		await expect(heading.locator('img')).toHaveAttribute('src', task.iconUrl);
		await expect(heading.locator('[data-group-icon] svg')).toBeHidden();
		await expect(view.getByRole('button', { name: 'Bug 2', exact: true }).locator('img')).toHaveAttribute('src', bug.iconUrl);
		await expect(view.getByRole('heading', { name: 'Ann Lee 3', exact: true }).locator('[data-group-icon="reporter"]')).toHaveText('AL');
	}
	await menu.getByRole('button', { name: 'Board', exact: true }).click();
	await menu.getByLabel('Subgroup').selectOption('type');
	const open = page.locator('section[aria-label="Open"]');
	await expect(open.getByRole('heading', { name: 'Task 1', exact: true }).locator('img')).toHaveAttribute('src', task.iconUrl);
	await expect(open.getByRole('heading', { name: 'Bug 1', exact: true }).locator('img')).toHaveAttribute('src', bug.iconUrl);
	await menu.getByLabel('Subgroup').selectOption('priority');
	await expect(open.getByRole('heading', { name: 'Normal 2', exact: true }).locator('svg')).toBeVisible();
	expect(jira.writes).toEqual([]);
});
