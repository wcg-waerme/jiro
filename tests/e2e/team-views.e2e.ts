import { expect, test } from '@playwright/test';
import { fakeJira } from './jira.ts';

test('Atlassian sign-in opens accessible team views and keeps the Jira favorite independent', async ({ page }) => {
	const jira = await fakeJira(page);
	const site = 'https://demo.atlassian.net';
	const target = { id: '81', name: 'Exports', jql: 'project = DEMO' };
	jira.filters = [target];
	const shared = { ...target, id: 'f-81', symbol: 'Flag', revision: 'original', owner: true };
	const included = { ...shared, id: 'f-82', name: 'Planning', owner: false };
	const writes: unknown[] = [];
	await page.route('**/api/oauth', (route) => route.fulfill({ json: route.request().method() === 'GET' ? { site } : { url: '/login?oauth=finish' } }));
	await page.route('**/api/oauth/finish', (route) => route.fulfill({ json: {
		user: { id: 'me', name: 'Egor Tester' }, sessionId: jira.sessionId, site, kind: 'cloud', oauth: true
	} }));
	await page.route('**/api/team-views', async (route) => {
		const req = route.request();
		expect(req.headers()['x-jiro-session']).toBe(jira.sessionId);
		if (req.method() === 'GET') return route.fulfill({ json: [included, shared] });
		writes.push(req.postDataJSON());
		shared.symbol = req.postDataJSON().symbol;
		await route.fulfill({ json: {} });
	});
	await page.goto('/login');
	await page.getByRole('button', { name: 'Continue with Atlassian' }).click();
	const views = page.getByRole('region', { name: 'Views', exact: true });
	const visible = views.getByRole('button', { name: 'Planning Team view' });
	await expect(visible).toHaveCount(1);
	await visible.click();
	await expect(page.getByRole('heading', { name: 'Planning' })).toBeVisible();
	await visible.click({ button: 'right' });
	await expect(page.getByRole('option', { name: 'Add to Favorites' })).toBeVisible();
	await expect(page.getByRole('option', { name: 'Team view…' })).toHaveCount(0);
	await page.keyboard.press('Escape');
	const owner = views.getByRole('button', { name: 'Exports Team view' });
	await expect(owner).toHaveCount(1);
	await owner.click({ button: 'right' });
	await page.getByRole('option', { name: 'Team view…' }).click();
	await page.getByRole('button', { name: 'Rocket', exact: true }).click();
	await page.getByRole('button', { name: 'Save icon' }).click();
	await expect.poll(() => writes).toEqual([{ id: '81', revision: 'original', symbol: 'Rocket' }]);
	await expect(owner.locator('svg.lucide-rocket')).toBeVisible();
	expect(jira.favoriteFilters.size).toBe(0);
});
