import { expect, test } from '@playwright/test';
import { fakeJira, signIn } from './jira.ts';

test('New issue uses the last space opened and a later successful Create more in this login', async ({ page }) => {
	const jira = await fakeJira(page);
	jira.issues[2].key = 'OPS-3';
	jira.issues[2].fields.project = { key: 'OPS', name: 'Operations', projectTypeKey: 'software' };
	await page.route('**/createmeta/OPS/issuetypes**', (route) => route.fulfill({
		json: new URL(route.request().url()).pathname.endsWith('/issuetypes')
			? { issueTypes: [{ id: '201', name: 'Request' }] } : { fields: [] }
	}));
	await signIn(page);
	await page.locator('main [data-key="OPS-3"]').click();
	await expect(page.locator('aside [data-status-button]')).toBeVisible();
	await page.getByRole('button', { name: 'Back to list' }).click();
	await page.locator('main [data-key="DEMO-1"]').waitFor();
	// No active issue or keyboard cursor after a reload.
	await page.reload();
	await page.locator('main [data-key="DEMO-1"]').waitFor();
	await page.keyboard.press('c');
	const form = page.getByRole('dialog', { name: 'New issue' });
	await expect(form.getByRole('heading', { name: 'New issue' })).toBeVisible();
	await form.getByRole('button', { name: 'Space, Operations (OPS)' }).click();
	await page.getByRole('option', { name: 'Demo project (DEMO)' }).click();
	await expect(form.getByRole('button', { name: 'Assignee' }).locator('svg')).toBeVisible();
	await form.getByLabel('Create more').check();
	await form.getByLabel('Title').fill('Review fixes');
	const create = form.getByRole('button', { name: 'Create issue' });
	await expect(create).toHaveText('Create');
	await create.click();
	await expect(form.getByRole('status')).toContainText('DEMO-6 created');
	await form.getByRole('button', { name: 'Cancel' }).click();
	await expect(form).toHaveCount(0);
	await page.keyboard.press('c');
	await expect(form.getByRole('button', { name: 'Space, Demo project (DEMO)' })).toBeVisible();
	expect(await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('jiro.create.')))).toEqual([]);
});

test('More fields submits only supported, filled values for the active create screen', async ({ page }) => {
	const jira = await fakeJira(page);
	await page.route('**/createmeta/DEMO/issuetypes/100**', (route) => route.fulfill({ json: { fields: [
		{ fieldId: 'duedate', name: 'Due date', schema: { type: 'date' }, operations: ['set'] },
		{ fieldId: 'customfield_10', name: 'Estimate', schema: { type: 'number' } },
		{ fieldId: 'customfield_11', name: 'Notes', schema: { type: 'string', custom: 'jira:textarea' } },
		{ fieldId: 'customfield_12', name: 'Region', schema: { type: 'option-with-child' },
			allowedValues: [{ id: '10', value: 'North', children: [{ id: '11', value: 'Lake' }] }] },
		{ fieldId: 'customfield_13', name: 'Unused', schema: { type: 'string' } },
		{ fieldId: 'customfield_14', name: 'Managed', schema: { type: 'string' }, operations: ['add'] },
		{ fieldId: 'customfield_15', name: 'Team', schema: { type: 'team' } }
	] } }));
	await signIn(page);
	await page.locator('main [data-key="DEMO-1"]').waitFor();
	await page.keyboard.press('c');
	const form = page.getByRole('dialog', { name: 'New issue' });
	await form.getByLabel('Title').fill('Check payload');
	await form.getByText('More fields (5)').click();
	await expect(form.getByLabel('Managed')).toHaveCount(0);
	await form.getByLabel('Due date').fill('2027-01-03');
	await form.getByLabel('Estimate').fill('0');
	await form.getByLabel('Notes').fill('First\nSecond');
	await form.getByLabel('Region', { exact: true }).selectOption('10');
	await form.getByLabel('Region detail').selectOption('11');
	await form.getByText('More fields (5)').click();
	await form.getByRole('button', { name: 'Create issue' }).click();
	await expect.poll(() => jira.writes.find((w) => w.path === 'api/3/issue')?.body.fields).toEqual({
		project: { key: 'DEMO' }, issuetype: { id: '100' }, summary: 'Check payload', duedate: '2027-01-03', customfield_10: 0,
		customfield_11: { type: 'doc', version: 1, content: ['First', 'Second'].map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })) },
		customfield_12: { id: '10', child: { id: '11' } }
	});
});
