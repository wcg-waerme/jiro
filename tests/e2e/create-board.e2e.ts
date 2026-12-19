import { expect, test } from '@playwright/test';
import { fakeJira, signIn } from './jira.ts';

test('New board uses a saved view, keeps refused input and opens the confirmed board after reload', async ({ page }) => {
	const jira = await fakeJira(page);
	jira.filters = [{ id: '70', name: 'Team backlog', jql: 'project = DEMO ORDER BY Rank ASC' }];
	const posted: unknown[] = [];
	const board = { id: 7, name: 'Planning', type: 'scrum' };
	await page.route(/\/agile\/1\.0\/board(?:\?.*)?$/, (route) => {
		const req = route.request();
		if (req.method() === 'GET') return route.fulfill({ json: { values: posted.length === 2 ? [board] : [] } });
		expect(req.method()).toBe('POST');
		expect(req.headers()['x-jiro-session']).toBe(jira.sessionId);
		posted.push(req.postDataJSON());
		if (posted.length === 1) return route.fulfill({ status: 403, json: { errorMessages: ['No board permission'] } });
		return route.fulfill({ status: 201, json: board });
	});
	await signIn(page);
	const nav = page.getByRole('navigation', { name: 'Sidebar' });
	await nav.getByRole('button', { name: 'New board' }).click();
	const form = page.getByRole('dialog', { name: 'New board' });
	const create = form.getByRole('button', { name: 'Create in Jira' });
	await expect(create).toBeDisabled();
	await form.getByLabel('Board name').fill(' Planning ');
	await form.getByLabel('Board type').selectOption('scrum');
	await form.getByLabel('Space').selectOption('DEMO');
	await form.getByLabel('Saved view').selectOption('f-70');
	await expect(form).toContainText('sharing');
	await create.click();
	await expect(form.getByRole('alert')).toContainText('No board permission');
	await expect(form.getByLabel('Board name')).toHaveValue(' Planning ');
	await expect(form.getByLabel('Saved view')).toHaveValue('f-70');
	expect(posted).toEqual([{ name: 'Planning', type: 'scrum', filterId: 70, location: { type: 'project', projectKeyOrId: 'DEMO' } }]);
	const resolved = page.waitForResponse((response) => response.url().endsWith('/board/7/configuration'));
	await create.click();
	await resolved;
	await expect(form).toHaveCount(0);
	const heading = page.getByRole('heading', { name: 'Planning', exact: true });
	await expect(heading).toBeVisible();
	await page.reload();
	await expect(heading).toBeVisible();
	await expect(nav.getByRole('button', { name: 'Planning', exact: true })).toHaveAttribute('aria-current', 'page');
	expect(posted).toEqual([posted[0], posted[0]]);
	expect(jira.writes.filter((w) => w.path.includes('filter'))).toEqual([]);
});

test('New board needs a saved view and never creates one implicitly', async ({ page }) => {
	const jira = await fakeJira(page);
	await signIn(page);
	await page.getByRole('button', { name: 'New board' }).click();
	const form = page.getByRole('dialog', { name: 'New board' });
	await expect(form).toContainText('Save a view in Search');
	await expect(form.getByRole('button', { name: 'Create in Jira' })).toBeDisabled();
	await form.getByRole('button', { name: 'Cancel' }).click();
	await expect(form).toHaveCount(0);
	expect(jira.writes).toEqual([]);
});

test.describe('New board on a phone', () => {
	test.use({ viewport: { width: 382, height: 580 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });

	test('a missing acknowledgement prevents a duplicate board and a catalog space is selectable', async ({ page }) => {
		const jira = await fakeJira(page);
		jira.filters = [{ id: '77', name: 'Operations work', jql: 'project = OPS' }];
		const posted: unknown[] = [];
		await page.route('**/agile/1.0/board', (route) => {
			posted.push(route.request().postDataJSON());
			return route.fulfill({ status: 201, json: {} });
		});
		await signIn(page);
		await page.getByRole('button', { name: 'Menu', exact: true }).tap();
		await page.getByRole('button', { name: 'New board' }).tap();
		const form = page.getByRole('dialog', { name: 'New board' });
		await form.getByLabel('Board name').fill('Operations board');
		await form.getByLabel('Space').selectOption('OPS');
		await form.getByLabel('Saved view').selectOption('f-77');
		await expect(form).toContainText('Rank');
		const create = form.getByRole('button', { name: 'Create in Jira' });
		await create.tap();
		await expect(form.getByRole('alert')).toContainText('Check Jira');
		await expect(create).toBeDisabled();
		await form.getByRole('button', { name: 'Close' }).tap();
		expect(posted).toEqual([{ name: 'Operations board', type: 'kanban', filterId: 77, location: { type: 'project', projectKeyOrId: 'OPS' } }]);
	});
});
