import { expect, test } from '@playwright/test';
import { fakeJira, signIn } from './jira.ts';

const goal = 'ari:cloud:townsquare:00000000-0000-0000-0000-000000000001:goal/11111111-2222-3333-4444-555555555555';
const project = { id: goal.replace(':goal/', ':project/'), key: 'DES-5', name: 'Redesign' };
const fields = { customfield_13548: [{ id: goal }], customfield_13549: project };

test('native planning links narrow by project and open a related issue with Back to the source', async ({ page }) => {
	const jira = await fakeJira(page);
	Object.assign(jira.issues[0].fields, fields);
	Object.assign(jira.issues[1].fields, fields);
	Object.assign(jira.issues[2].fields, { customfield_13548: fields.customfield_13548 });
	Object.assign(jira.issues[3].fields, { customfield_13548: [{ id: goal + '-other' }] });
	const reads: string[] = [];
	await page.route('**/api/2/search/jql', route => {
		const { jql, nextPageToken } = route.request().postDataJSON();
		if (!jql.startsWith('cf[13548]')) return route.fallback();
		reads.push(nextPageToken || 'first');
		return route.fulfill({ json: nextPageToken ?
			{ issues: [jira.issues[2]], isLast: true } :
			{ issues: [jira.issues[0], jira.issues[1], jira.issues[3]], nextPageToken: 'second' } });
	});
	await signIn(page);
	await page.locator('main [data-key="DEMO-1"]').click();
	const group = page.getByRole('group', { name: 'Goals and projects' });
	await expect(group.getByRole('button', { name: 'Project Redesign' })).toBeVisible();
	expect(reads).toEqual([]);
	await group.getByRole('button', { name: 'Goal 11111111' }).click();
	const panel = page.getByRole('region', { name: 'Linked work' });
	await expect(panel.getByText('DEMO-2')).toBeVisible();
	await expect(panel.getByText('DEMO-4')).toHaveCount(0);
	expect(reads).toEqual(['first']);
	await panel.getByRole('button', { name: 'Load more' }).click();
	await expect(panel.getByText('DEMO-3')).toBeVisible();
	expect(reads).toEqual(['first', 'second']);
	await panel.getByRole('combobox', { name: 'Also linked to project' }).selectOption({ label: 'Redesign' });
	await expect(panel.getByText('DEMO-3')).toHaveCount(0);
	// A fresh details response must verify both pages without losing the user's filter.
	await page.evaluate(() => window.dispatchEvent(new Event('online')));
	await expect.poll(() => reads).toEqual(['first', 'second', 'first', 'second']);
	await expect(panel.getByRole('combobox')).toHaveValue(project.id);
	await expect(panel.getByText('DEMO-3')).toHaveCount(0);
	await panel.getByRole('combobox').selectOption({ label: 'All projects' });
	await expect(panel.getByText('DEMO-3')).toBeVisible();
	await panel.getByText('DEMO-2').click();
	await expect(page.getByRole('button', { name: 'Copy DEMO-2', exact: true })).toBeVisible();
	await page.goBack();
	await expect(page.getByRole('button', { name: 'Copy DEMO-1', exact: true })).toBeVisible();
	await expect(group).toBeVisible();
	expect(jira.writes).toEqual([]);
});

test('project access failure leaves the ticket intact on a compact screen', async ({ page }) => {
	await page.setViewportSize({ width: 347, height: 600 });
	const jira = await fakeJira(page);
	Object.assign(jira.issues[0].fields, fields);
	await page.route('**/api/2/search/jql', route => {
		if (!route.request().postDataJSON().jql.startsWith('cf[13549]')) return route.fallback();
		return route.fulfill({ status: 403, json: { errorMessages: ['Restricted'] } });
	});
	await signIn(page);
	await page.locator('main [data-key="DEMO-1"]').click();
	const project = page.getByRole('button', { name: 'Project Redesign' });
	await project.click();
	await expect(page.getByText('Linked work is unavailable.')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Copy DEMO-1', exact: true })).toBeVisible();
	await project.click();
	await expect(page.getByRole('region', { name: 'Linked work' })).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Goal 11111111' })).toBeVisible();
	expect(jira.writes).toEqual([]);
});
