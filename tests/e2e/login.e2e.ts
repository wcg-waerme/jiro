import { expect, test } from '@playwright/test';
import { fakeJira } from './jira.ts';

const site = 'https://demo.atlassian.net';

test('policy documents are visible before OAuth and in the mobile workspace menu', async ({ page }) => {
	await page.setViewportSize({ width: 382, height: 580 });
	const jira = await fakeJira(page);
	const privacy = 'https://docs.example.invalid/privacy';
	const terms = 'https://docs.example.invalid/terms';
	await page.route('**/api/privacy', r => r.fulfill({ json: { minimize: true, privacy, terms } }));
	await page.route('**/api/oauth', r => r.fulfill({ json: r.request().method() === 'GET' ? { site } : { url: '/login?oauth=finish' } }));
	await page.route('**/api/oauth/finish', r => r.fulfill({ json: {
		user: { id: 'me', name: 'Egor Tester' }, sessionId: jira.sessionId, site, kind: 'cloud', oauth: true
	} }));
	await page.route('**/api/team-views', r => r.fulfill({ json: [] }));
	async function checkDocuments() {
		for (const [name, url] of [['Privacy notice', privacy], ['Terms of use', terms]]) {
			const link = page.getByRole('link', { name, exact: true });
			await expect(link).toBeInViewport();
			await expect(link).toHaveAttribute('href', url);
			await expect(link).toHaveAttribute('target', '_blank');
			await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
		}
	}
	await page.goto('/login');
	await checkDocuments();
	await page.getByRole('button', { name: 'Continue with Atlassian' }).click();
	await page.getByRole('button', { name: 'Menu', exact: true }).click();
	await page.locator('[popovertarget="workspace"]').click();
	await checkDocuments();
});

test('a slow sign-in check never reveals credentials and the token form is an explicit alternative', async ({ page }) => {
	await fakeJira(page);
	await page.setViewportSize({ width: 382, height: 580 });
	const { promise, resolve } = Promise.withResolvers<void>();
	await page.route('**/api/oauth', async (route) => {
		await promise;
		await route.fulfill({ json: { site } });
	});
	await page.goto('/login');
	await expect(page.getByRole('status')).toHaveText('Checking sign-in options…');
	await expect(page.locator('input')).toHaveCount(0);
	resolve();
	const preferred = page.getByRole('button', { name: 'Continue with Atlassian' });
	const alternative = page.getByRole('button', { name: 'Sign in with an API token' });
	await expect(preferred).toBeVisible();
	await expect(alternative).toBeInViewport();
	await expect(page.locator('input')).toHaveCount(0);
	await alternative.press('Enter');
	await expect(preferred).toHaveCount(0);
	await expect(page.getByLabel('Jira site')).toBeFocused();
	await expect(page.getByLabel('Jira site')).toHaveValue(site);
	await page.getByLabel('API token').fill('discard');
	await page.getByRole('button', { name: 'Back to sign-in options' }).click();
	await expect(preferred).toBeFocused();
	await alternative.click();
	await expect(page.getByLabel('API token')).toHaveValue('');
	await page.getByLabel('Email').fill('egor@example.com');
	await page.getByLabel('API token').fill('token');
	await page.getByRole('button', { name: 'Sign in', exact: true }).click();
	await expect(page.getByRole('heading', { name: 'My issues' })).toBeVisible();
});

test('a failed OAuth callback offers a retry without opening the token form', async ({ page }) => {
	await page.route('**/api/oauth/finish', (route) => route.fulfill({ status: 401 }));
	await page.route('**/api/oauth', (route) => route.fulfill({ json: { site } }));
	await page.goto('/login?oauth=finish');
	await expect(page.getByRole('alert')).toContainText('Could not sign in with Atlassian');
	await expect(page.getByRole('button', { name: 'Continue with Atlassian' })).toBeEnabled();
	await expect(page.locator('input')).toHaveCount(0);
});

test('a failed options check differs from a token-only deployment', async ({ page }) => {
	await page.route('**/api/oauth', (route) => route.fulfill({ json: { site: null } }));
	await page.route('**/api/oauth', (route) => route.fulfill({ status: 503 }), { times: 1 });
	await page.goto('/login');
	await expect(page.getByRole('alert')).toContainText('Could not load sign-in options');
	await expect(page.locator('input')).toHaveCount(0);
	await page.getByRole('button', { name: 'Try again' }).click();
	await expect(page.getByLabel('API token')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Continue with Atlassian' })).toHaveCount(0);
	await page.getByRole('button', { name: 'Server / Data Center' }).click();
	await expect(page.getByLabel('Personal access token')).toBeVisible();
});
