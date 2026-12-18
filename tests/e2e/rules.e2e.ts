import { expect, test } from '@playwright/test';
import { fakeJira, signIn } from './jira.ts';

test('rules send nested Jira clauses, site operators and the original sort to Search', async ({ page }) => {
	await fakeJira(page);
	await page.route('**/jql/autocompletedata', (route) => route.fulfill({ json: {
		visibleFieldNames: [{ value: 'cf[42]', displayName: 'Target date', operators: ['>=', 'is'], types: ['java.util.Date'] }]
	} }));
	await signIn(page);
	await page.getByRole('button', { name: 'Search', exact: true }).click();
	const query = page.getByRole('searchbox', { name: 'Search Jira' });
	await query.fill('project = DEMO ORDER BY priority DESC, updated');
	const trigger = page.getByRole('button', { name: 'Rules', exact: true });
	await trigger.click();
	const dialog = page.getByRole('dialog', { name: 'Filter rules' });
	await dialog.getByRole('button', { name: 'Add group' }).click();
	await expect(dialog.getByLabel('Match rules').last()).toHaveValue('OR');
	await expect(dialog.getByRole('button', { name: 'Apply' })).toBeDisabled();
	await dialog.getByLabel('Rule field').last().selectOption('assignee');
	await dialog.getByLabel('Rule value').last().fill('currentUser()');
	await dialog.getByRole('button', { name: 'Add rule' }).first().click();
	await dialog.getByLabel('Rule field').last().selectOption({ label: 'Target date' });
	await expect(dialog.getByLabel('Operator').last().locator('option')).toHaveCount(2);
	await dialog.getByLabel('Rule value').last().fill('startOfWeek()');
	const jql = 'project = DEMO AND (assignee = currentUser() OR cf[42] >= startOfWeek()) ORDER BY priority DESC, updated';
	await expect(dialog.getByLabel('JQL preview')).toHaveText(jql);
	const sent = page.waitForRequest((r) => r.url().endsWith('/search/jql') && r.postDataJSON().jql === jql);
	await page.keyboard.press('ControlOrMeta+Enter');
	await sent;
	await expect(query).toHaveValue(jql);
	await expect(trigger).toBeFocused();
});

test('editing a saved filter changes only the draft until Save and survives a reload', async ({ page }) => {
	const jira = await fakeJira(page);
	const original = 'project = DEMO AND labels IN ("A, B", "QA") ORDER BY rank';
	jira.filters = [{ id: '7', name: 'Team bugs', jql: original }];
	await signIn(page);
	await page.locator('nav').getByRole('button', { name: 'Team bugs' }).click();
	const trigger = page.getByRole('button', { name: 'Rules', exact: true });
	const dialog = page.getByRole('dialog', { name: 'Filter rules' });
	const query = page.getByRole('searchbox', { name: 'Filter’s JQL' });
	await trigger.click();
	await dialog.getByLabel('Match rules').selectOption('OR');
	await page.keyboard.press('Escape');
	await expect(trigger).toBeFocused();
	await expect(query).toHaveValue(original);
	await trigger.click();
	await dialog.getByLabel('Match rules').selectOption('OR');
	await dialog.getByRole('button', { name: 'Value', exact: true }).click();
	await dialog.getByLabel('Rule value').last().fill('Beta');
	await dialog.getByRole('button', { name: 'Apply' }).click();
	const edited = 'project = DEMO OR labels IN ("A, B", "QA", "Beta") ORDER BY rank';
	await expect(query).toHaveValue(edited);
	expect(jira.filters[0].jql).toBe(original);
	await page.getByRole('button', { name: 'Save', exact: true }).click();
	await expect.poll(() => jira.filters[0].jql).toBe(edited);
	await expect(page.getByRole('button', { name: 'Revert' })).toHaveCount(0);
	await page.reload();
	await expect(query).toHaveValue(edited);
});

test('narrow Rules sheet keeps advanced JQL and unfinished input intact', async ({ page }) => {
	await fakeJira(page);
	await signIn(page);
	await page.getByRole('button', { name: 'Search', exact: true }).click();
	await page.setViewportSize({ width: 347, height: 525 });
	const query = page.getByRole('searchbox', { name: 'Search Jira' });
	const trigger = page.getByRole('button', { name: 'Rules', exact: true });
	const dialog = page.getByRole('dialog', { name: 'Filter rules' });
	for (const raw of ['status CHANGED AFTER startOfWeek()', 'project = DEMO AND (status =']) {
		await query.fill(raw);
		await trigger.click();
		await expect(dialog.getByRole('button', { name: 'Apply' })).toHaveCount(0);
		await dialog.getByRole('button', { name: 'Edit JQL' }).click();
		await expect(query).toHaveValue(raw);
	}
	await query.fill('project = DEMO AND (status = Open OR assignee IS EMPTY)');
	await trigger.click();
	await expect(dialog.getByLabel('Rule field')).toHaveCount(3);
	await expect(dialog.getByLabel('Rule field').last()).toBeVisible();
	const bounds = await dialog.locator('select, input').evaluateAll((controls) => controls.every((c) => c.getBoundingClientRect().right <= innerWidth && c.getBoundingClientRect().left >= 0));
	expect(bounds).toBe(true);
	await dialog.getByLabel('Operator').last().selectOption('IS NOT EMPTY');
	await dialog.getByRole('button', { name: 'Apply' }).click();
	await expect(query).toHaveValue('project = DEMO AND (status = Open OR assignee IS NOT EMPTY)');
});

test('refining the current board opens its Jira query as a copy, including the active facets', async ({ page }) => {
	const jira = await fakeJira(page);
	await signIn(page);
	await page.locator('main [data-key="DEMO-1"]').waitFor();
	await page.keyboard.press('2');
	await page.getByRole('button', { name: 'Filter', exact: true }).click();
	await page.getByRole('option', { name: /^Status/ }).click();
	await page.getByRole('option', { name: /In Development/ }).click();
	await page.keyboard.press('Escape');
	await page.getByRole('button', { name: 'Filter', exact: true }).click();
	await page.getByRole('option', { name: 'Refine with rules in Search' }).click();
	const dialog = page.getByRole('dialog', { name: 'Filter rules' });
	await expect(dialog.getByLabel('Rule field')).toHaveCount(3);
	await expect(page.getByRole('searchbox', { name: 'Search Jira' })).toHaveValue('(assignee = currentUser() AND resolution = Unresolved) AND (status in ("In Development")) ORDER BY updated DESC');
	await page.keyboard.press('Escape');
	await page.goBack();
	await expect(page.locator('main [data-key]')).toHaveCount(2);
	expect(jira.writes).toEqual([]);
});

test('saving a sprint board includes the current active sprints and mapped column statuses', async ({ page }) => {
	const jira = await fakeJira(page);
	jira.scrum = true;
	jira.sprints = [{ id: 17, name: 'Active', state: 'active' }, { id: 19, name: 'Next', state: 'future' }];
	jira.issues[0].fields.customfield_6 = [jira.sprints[0]];
	await signIn(page);
	await page.getByRole('button', { name: 'DEMO board' }).click();
	await expect(page.locator('main [data-key]')).toHaveCount(1);
	await page.getByRole('button', { name: 'Display' }).click();
	await page.getByPlaceholder('Save as filter…').fill('Current sprint');
	await page.getByRole('button', { name: 'Save', exact: true }).click();
	await expect.poll(() => jira.filters.find((f) => f.name === 'Current sprint')?.jql).toContain('sprint in (17)');
	const saved = jira.filters.find((f) => f.name === 'Current sprint')!.jql;
	expect(saved).toContain('status in (1, 2, 3)');
	expect(saved).toMatch(/ORDER BY Rank ASC$/);
});
