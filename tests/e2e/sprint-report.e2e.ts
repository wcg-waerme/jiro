import { expect, test, type Page } from '@playwright/test';
import { fakeJira, signIn } from './jira.ts';

async function report(page: Page) {
	const jira = await fakeJira(page);
	jira.scrum = true;
	jira.sprints = [{ id: 1, name: 'Sprint One', state: 'active' }];
	jira.issues[0].fields.customfield_6 = [jira.sprints[0]];
	const tokens: (string | null)[] = [];
	await page.route('**/software/1.0/board/7/sprint/1/issue?**', (route) => {
		const token = new URL(route.request().url()).searchParams.get('nextPageToken');
		tokens.push(token);
		return route.fulfill({ json: { issues: [jira.issues[token ? 1 : 0]], nextPageToken: token ? undefined : 'a+b?' } });
	});
	await signIn(page);
	await page.getByRole('button', { name: 'DEMO board' }).click();
	await expect(page.locator('main [data-key]')).toHaveCount(1);
	await page.keyboard.press('g');
	await page.keyboard.press('i');
	const panel = page.getByRole('region', { name: 'Sprint report' });
	await expect(panel.locator('[data-report-issue]')).toHaveCount(2);
	expect(tokens).toEqual([null, 'a+b?']);
	expect(jira.writes).toEqual([]);
	return panel;
}

test('current board status remains available when Jira declines sprint history', async ({ page }) => {
	const panel = await report(page);
	await page.route('**/greenhopper/**', (route) => route.fulfill({ status: 403, json: {} }));
	await panel.getByRole('button', { name: 'Show history' }).click();
	await expect(panel.getByRole('status')).toContainText('didn’t provide sprint history');
	await expect(panel.locator('[data-report-issue]')).toHaveCount(2);
	await expect(panel.getByRole('img')).toHaveCount(0);
	await expect(page.getByText('Velocity unavailable for this account.')).toBeVisible();
	await panel.locator('[data-report-issue="DEMO-1"]').click();
	await expect(page.locator('aside')).toBeVisible();
});

test('a rate limit on history keeps the last successful snapshot available', async ({ page }) => {
	const panel = await report(page);
	await page.route('**/greenhopper/**', (route) => route.fulfill({ status: 429, headers: { 'Retry-After': '60' }, json: {} }));
	await panel.getByRole('button', { name: 'Show history' }).click();
	await expect(panel.getByRole('status')).toContainText('didn’t provide sprint history');
	await expect(panel.locator('[data-report-issue]')).toHaveCount(2);
	await panel.getByRole('button', { name: 'Current status' }).click();
	await expect(panel.locator('[data-report-issue]')).toHaveCount(2);
});

test('sprint report separates historical estimates from the live snapshot', async ({ page }) => {
	const panel = await report(page);
	await page.route('**/greenhopper/**', (route) => {
		const item = { key: 'DEMO-1', summary: 'A completed task' };
		const url = route.request().url();
		const data = url.includes('/velocity') ? {
			sprints: [{ id: 2, name: 'Earlier' }], velocityStatEntries: { 2: { estimated: { value: 3 }, completed: { value: 2 } } }
		} : url.includes('/sprintreport') ? {
			sprint: { name: 'Sprint One' }, contents: { completedIssues: [item], issuesNotCompletedInCurrentSprint: [], puntedIssues: [] }
		} : { startTime: 10, endTime: 20, changes: { 3: [{ key: item.key, added: true }], 15: [{ key: item.key, column: { done: true } }] } };
		return route.fulfill({ json: data });
	});
	await panel.getByRole('button', { name: 'Show history' }).click();
	await expect(panel.getByRole('img', { name: /Burndown/ })).toBeVisible();
	await expect(panel.locator('[data-report-issue]')).toContainText('A completed task');
	await expect(page.getByRole('region', { name: 'Velocity' })).toContainText('2 a sprint on average');
	await panel.getByRole('button', { name: 'Current status' }).click();
	await expect(panel.locator('[data-report-issue]')).toHaveCount(2);
});
