import { expect, test } from '@playwright/test';
import { fakeJira, signIn } from './jira.ts';

test('typing the key of a listed space offers one choice', async ({ page }) => {
	await fakeJira(page);
	await signIn(page);
	await page.getByRole('button', { name: 'Search', exact: true }).click();
	await page.getByRole('searchbox', { name: 'Search Jira' }).fill('project = OPS');
	await page.getByRole('button', { name: 'Rules', exact: true }).click();
	const dialog = page.getByRole('dialog', { name: 'Filter rules' });
	await dialog.getByRole('button', { name: 'Choose Space' }).click();
	await page.getByPlaceholder('Space…').fill('OPS');
	const options = page.getByRole('listbox').getByRole('option');
	await expect(options).toHaveCount(1);
	await expect(options.first()).toContainText('Operations');
	await options.first().click();
	await expect(dialog.getByLabel('JQL preview')).toContainText('OPS');
});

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
	await dialog.getByLabel('Rule field').last().click();
	await page.getByRole('option', { name: /^Assignee/ }).click();
	await dialog.getByRole('button', { name: 'Choose Assignee' }).click();
	const first = page.getByRole('listbox').getByRole('option').first();
	await expect(first).toContainText('Me');
	await expect(first).toContainText('ET');
	await first.click();
	await dialog.getByRole('button', { name: 'Add rule' }).first().click();
	await dialog.getByLabel('Rule field').last().click();
	await expect(page.getByRole('option', { name: /More fields/ })).toBeVisible();
	await page.getByPlaceholder('Find a field…').fill('Target');
	await page.getByRole('option', { name: /Target date/ }).click();
	await expect(dialog.getByLabel('Operator').last().locator('option')).toHaveCount(2);
	await dialog.getByRole('button', { name: 'Date shortcuts' }).click();
	await page.getByRole('option', { name: /startOfWeek/ }).click();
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
	const query = page.getByRole('searchbox', { name: 'View query' });
	await expect(query).toHaveCount(0);
	await page.getByRole('button', { name: 'Edit view query' }).click();
	await trigger.click();
	await dialog.getByLabel('Match rules').selectOption('OR');
	await page.keyboard.press('Escape');
	await expect(trigger).toBeFocused();
	await expect(query).toHaveValue(original);
	await trigger.click();
	await dialog.getByLabel('Match rules').selectOption('OR');
	await dialog.getByRole('button', { name: 'Add another' }).click();
	await dialog.getByRole('button', { name: 'Choose Labels' }).last().click();
	await expect(page.getByRole('option', { name: /^frontend/ })).toBeVisible();
	const label = page.getByPlaceholder('Labels…');
	await label.pressSequentially('1Beta');
	await expect(label).toHaveValue('1Beta');
	await page.getByRole('option', { name: /^1Beta/ }).click();
	await dialog.getByRole('button', { name: 'Apply' }).click();
	const edited = 'project = DEMO OR labels IN ("A, B", "QA", "1Beta") ORDER BY rank';
	await expect(query).toHaveValue(edited);
	expect(jira.filters[0].jql).toBe(original);
	await page.getByRole('button', { name: 'Save', exact: true }).click();
	await expect.poll(() => jira.filters[0].jql).toBe(edited);
	await expect(page.getByRole('button', { name: 'Revert' })).toHaveCount(0);
	await page.reload();
	await page.getByRole('button', { name: 'Edit view query' }).click();
	await expect(query).toHaveValue(edited);
});

test('narrow Rules sheet keeps advanced JQL and unfinished input intact', async ({ page }) => {
	await fakeJira(page);
	await signIn(page);
	await page.getByRole('button', { name: 'Search', exact: true }).click();
	await page.setViewportSize({ width: 347, height: 525 });
	const query = page.getByRole('searchbox', { name: 'Search Jira' });
	const trigger = page.getByRole('button', { name: 'Filter', exact: true });
	const dialog = page.getByRole('dialog', { name: 'Filter rules' });
	for (const raw of ['status CHANGED AFTER startOfWeek()', 'project = DEMO AND (status =']) {
		await query.fill(raw);
		await trigger.click();
		await page.getByRole('option', { name: /^Rules/ }).click();
		await expect(dialog.getByRole('button', { name: 'Apply' })).toHaveCount(0);
		await dialog.getByRole('button', { name: 'Edit JQL' }).click();
		await expect(query).toHaveValue(raw);
	}
	await query.fill('project = DEMO AND (status = Open OR assignee IS EMPTY)');
	await trigger.click();
	await page.getByRole('option', { name: /^Rules/ }).click();
	await expect(dialog.getByLabel('Rule field')).toHaveCount(3);
	await expect(dialog.getByLabel('Rule field').last()).toBeVisible();
	const bounds = await dialog.locator('select, input, button').evaluateAll((controls) => controls.every((c) => c.getBoundingClientRect().right <= innerWidth && c.getBoundingClientRect().left >= 0));
	expect(bounds).toBe(true);
	await dialog.getByLabel('Operator').last().selectOption('IS NOT EMPTY');
	await dialog.getByRole('button', { name: 'Apply' }).click();
	await expect(query).toHaveValue('project = DEMO AND (status = Open OR assignee IS NOT EMPTY)');
});

test('rules edit the active facets without leaving the board or changing its scope', async ({ page }) => {
	const jira = await fakeJira(page);
	await signIn(page);
	await page.locator('main [data-key="DEMO-1"]').waitFor();
	await page.keyboard.press('2');
	await page.getByRole('button', { name: 'Filter', exact: true }).click();
	await page.getByRole('option', { name: /^Status\s*\d?$/ }).click();
	await page.getByRole('option', { name: /In Development/ }).click();
	await page.keyboard.press('Escape');
	await page.getByRole('button', { name: 'Filter', exact: true }).click();
	await page.getByRole('option', { name: 'Rules' }).click();
	const dialog = page.getByRole('dialog', { name: 'Filter rules' });
	await expect(dialog.getByLabel('Rule field')).toHaveCount(1);
	await expect(dialog.getByText('In Development').first()).toBeVisible();
	await expect(page.getByRole('searchbox', { name: 'Search Jira' })).toHaveCount(0);
	await dialog.getByRole('button', { name: 'Apply' }).click();
	await expect(page.getByRole('button', { name: 'Remove In Development filter' })).toBeVisible();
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
	await page.getByPlaceholder('Save as view…').fill('Current sprint');
	await page.getByRole('button', { name: 'Save', exact: true }).click();
	await expect.poll(() => jira.filters.find((f) => f.name === 'Current sprint')?.jql).toContain('sprint in (17)');
	expect(jira.favoriteFilters.size).toBe(0);
	const saved = jira.filters.find((f) => f.name === 'Current sprint')!.jql;
	expect(saved).toContain('status in (1, 2, 3)');
	expect(saved).toMatch(/ORDER BY Rank ASC$/);
});

test('the mobile Search filter keeps Me in Assignee and groups workflow statuses by category', async ({ page }) => {
	await fakeJira(page);
	await signIn(page);
	await page.getByRole('button', { name: 'Search', exact: true }).click();
	await page.setViewportSize({ width: 382, height: 580 });
	const box = page.getByRole('searchbox', { name: 'Search Jira' });
	const trigger = page.getByRole('button', { name: 'Filter', exact: true });
	await box.fill('export');
	await trigger.click();
	await expect(page.getByRole('option', { name: /Assigned to me/ })).toHaveCount(0);
	await page.getByRole('option', { name: /^Assignee/ }).click();
	const self = page.getByRole('option').first();
	await expect(self).toContainText('Me');
	await self.click();
	await expect(self).toHaveAttribute('aria-selected', 'true');
	await expect(box).toHaveValue('export');
	await page.getByRole('button', { name: 'Back', exact: true }).click();
	await expect(page.getByRole('option', { name: /Assignee · Me/ })).toHaveAttribute('aria-selected', 'true');
	await page.getByRole('option', { name: /Status category/ }).click();
	await page.getByRole('option', { name: /In Progress/ }).click();
	await expect(box).toHaveValue('export');
	await page.getByRole('button', { name: 'Back', exact: true }).click();
	await page.getByRole('option', { name: /Clear filters/ }).click();
	await expect(box).toHaveValue('export');
});

test('status category narrows a local view and a rule can change its Jira query', async ({ page }) => {
	const jira = await fakeJira(page);
	jira.issues[3].fields.status = { id: '5', name: 'Review', statusCategory: { key: 'indeterminate' } };
	await signIn(page);
	await page.locator('main [data-key="DEMO-1"]').waitFor();
	await page.getByRole('button', { name: 'Filter', exact: true }).click();
	await page.getByRole('option', { name: /^Status category/ }).click();
	await page.getByRole('option', { name: /In Progress/ }).click();
	await expect(page.locator('main [data-key]')).toHaveCount(2);
	await page.getByRole('button', { name: 'Back', exact: true }).click();
	await page.getByRole('option', { name: 'Rules' }).click();
	const dialog = page.getByRole('dialog', { name: 'Filter rules' });
	await dialog.getByRole('button', { name: 'Choose Status category' }).click();
	await page.getByRole('listbox').getByRole('option', { name: /^Done/ }).click();
	await expect(dialog.getByLabel('JQL preview')).toContainText('statusCategory IN ("Done")');
	const sent = page.waitForRequest((req) => req.url().endsWith('/search/jql') &&
		req.postDataJSON().jql === '(assignee = currentUser() AND resolution = Unresolved) AND (statusCategory IN ("Done")) ORDER BY updated DESC');
	await dialog.getByRole('button', { name: 'Apply' }).click();
	await sent;
	await expect(page.getByRole('heading', { name: 'My issues' })).toBeVisible();
	await page.getByRole('button', { name: 'Filter', exact: true }).click();
	await page.getByRole('option', { name: 'Clear filters' }).click();
	await expect(page.locator('main [data-key]')).toHaveCount(4);
});
