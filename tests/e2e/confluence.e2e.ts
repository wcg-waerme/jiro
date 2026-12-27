import { expect, test, type Page } from '@playwright/test';
import { fakeJira } from './jira.ts';

const site = 'https://demo.atlassian.net';
const url = site + '/wiki/spaces/TEAM/pages/42/Review?src=mail#intro';

async function openIssue(page: Page, confluence = true) {
	const jira = await fakeJira(page);
	jira.webLinks['DEMO-1'] = [
		{ id: 1, object: { title: 'Review', url }, globalId: 'managed' },
		{ id: 2, object: { title: 'External', url: url.replace('demo.', 'other.') } }
	];
	await page.route('**/api/oauth', route => route.fulfill({ json: route.request().method() === 'GET'
		? { site, features: { planning: true, write: true, assets: true, confluence, renew: false } }
		: { url: '/login?oauth=finish' } }));
	await page.route('**/api/oauth/finish', route => route.fulfill({ json: {
		user: { id: 'me', name: 'Egor Tester' }, sessionId: jira.sessionId, site, kind: 'cloud', oauth: true
	} }));
	await page.route('**/api/team-views', route => route.fulfill({ json: [] }));
	await page.goto('/login');
	await page.getByRole('button', { name: 'Continue with Atlassian' }).click();
	await page.locator('main [data-key="DEMO-1"]').click();
	const links = page.getByRole('region', { name: 'Web links' });
	await expect(links.getByRole('link', { name: /Review/ })).toHaveAttribute('href', url);
	return { jira, preview: links.getByRole('button', { name: /Preview Confluence page/ }) };
}

test('Confluence is on demand, escapes text and does not reuse a preview when access is denied', async ({ page }) => {
	let requests = 0;
	await page.route('**/api/confluence', route => {
		const request = route.request();
		expect(request.method()).toBe('POST');
		expect(request.headers()['x-jiro-session']).toBe('demo-login');
		expect(request.postDataJSON()).toEqual({ id: '42' });
		return route.fulfill(++requests === 1 ? { json: { id: '42', title: 'Review plan', excerpt: '<b>First stage</b>' } }
			: { status: 403, json: {} });
	});
	const { preview, jira } = await openIssue(page);
	await expect(preview).toHaveCount(1);
	expect(requests).toBe(0);
	await preview.click();
	const dialog = page.getByRole('dialog', { name: 'Confluence preview' });
	await expect(dialog.getByRole('heading', { name: 'Review plan' })).toBeVisible();
	await expect(dialog.getByText('<b>First stage</b>')).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(preview).toBeFocused();
	await preview.click();
	await expect(dialog.getByRole('alert')).toContainText('unavailable');
	await expect(dialog.getByText('Review plan')).toHaveCount(0);
	expect(requests).toBe(2);
	expect(jira.writes).toEqual([]);
});

test('hiding the page discards a pending preview and its late response', async ({ page }) => {
	const pending = Promise.withResolvers<void>();
	let requested = false;
	await page.route('**/api/confluence', async route => {
		requested = true;
		await pending.promise;
		await route.fulfill({ json: { id: '42', title: 'Late page', excerpt: 'Hidden text' } });
	});
	const { preview } = await openIssue(page);
	try {
		await preview.click();
		await expect.poll(() => requested).toBe(true);
		await page.evaluate(() => {
			Object.defineProperty(document, 'hidden', { value: true, configurable: true });
			document.dispatchEvent(new Event('visibilitychange'));
		});
		await expect(page.getByRole('dialog', { name: 'Confluence preview' })).toHaveCount(0);
	} finally { pending.resolve(); }
	await expect(page.getByText('Hidden text')).toHaveCount(0);
});

test('disabled Confluence keeps ordinary issue links without a preview control', async ({ page }) => {
	const { preview } = await openIssue(page, false);
	await expect(preview).toHaveCount(0);
});
