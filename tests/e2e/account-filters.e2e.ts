import { expect, test } from '@playwright/test';
import { fakeJira, signIn } from './jira.ts';

test('quick filters stay with the signed-in site and account after reload', async ({ page }) => {
	const jira = await fakeJira(page);
	const one = 'https://demo.atlassian.net';
	const two = 'https://second.atlassian.net';
	const rows = page.locator('main [data-key]');
	await page.goto('/login');
	await page.evaluate(() => {
		localStorage.setItem('jiro.people', JSON.stringify({ mine: ['old-assignee'] }));
		localStorage.setItem('jiro.facets', JSON.stringify({ mine: ['r:old-reporter', 'v:old-reviewer'] }));
	});
	await signIn(page, one);
	await expect(rows).toHaveCount(4);
	await page.getByRole('button', { name: 'Filter', exact: true }).click();
	const picker = page.locator('[role=dialog]').filter({ has: page.locator('[role=listbox]') });
	await picker.getByRole('option', { name: 'Reviewer' }).click();
	await picker.getByRole('option', { name: /Ann Lee/ }).click();
	await expect(rows).toHaveCount(1);
	await page.reload();
	await expect(rows).toHaveCount(1);
	await expect(page.locator('main [data-key="DEMO-3"]')).toBeVisible();

	await page.route('**/api/login', (route) => route.fulfill({ json: {
		user: { id: 'second', name: 'Second user' }, site: route.request().postDataJSON().site,
		sessionId: jira.sessionId, kind: 'cloud'
	} }));
	await page.route('**/api/2/myself', (route) => route.fulfill({ json: { accountId: 'second', displayName: 'Second user' } }));
	// The stock fixture has no issues on its second site. Offer the same rows to reveal any inherited selection.
	await page.route('**/api/jira/second.atlassian.net/api/2/search/jql', route =>
		route.fulfill({ json: { issues: jira.issues, isLast: true } }));
	for (const site of [two, one]) {
		await signIn(page, site);
		await page.reload();
		await expect(rows).toHaveCount(4);
	}
});
