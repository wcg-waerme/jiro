import { expect, test, type Page } from '@playwright/test';
import { fakeJira } from './jira.ts';

const site = 'https://demo.atlassian.net';
const workspaceId = '00000000-0000-0000-0000-000000000002';
const asset = { id: '88', key: 'IT-88', label: 'Office screen', type: 'Monitor', schemaId: '4' };
const other = { ...asset, id: '89', key: 'IT-89', label: 'Conference screen' };
const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' }).getByRole('button', { name: 'Assets', exact: true });
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Assets', exact: true });

async function setup(page: Page, enabled = true) {
	const jira = await fakeJira(page);
	Object.assign(jira.issues[0].fields, {
		customfield_14001: [{ id: workspaceId + ':88', workspaceId, objectId: '88' }]
	});
	let probes = 0;
	await page.route('**/api/oauth', route => {
		const request = route.request();
		if (request.method() === 'POST') return route.fulfill({ json: { url: '/login?oauth=finish' } });
		if (request.headers()['x-jiro-session'] !== jira.sessionId) return route.fulfill({ json: { site } });
		probes++;
		return route.fulfill({ json: { site, features: { planning: true, write: true, assets: enabled, renew: false } } });
	});
	await page.route('**/api/oauth/finish', route => route.fulfill({ json: {
		user: { id: 'me', name: 'Egor Tester' }, sessionId: jira.sessionId, site, kind: 'cloud', oauth: true
	} }));
	await page.route('**/api/team-views', route => route.fulfill({ json: [] }));
	const calls: unknown[] = [];
	await page.route('**/api/assets', route => {
		const request = route.request();
		expect(request.method()).toBe('POST');
		expect(request.headers()['x-jiro-session']).toBe(jira.sessionId);
		expect(request.headers()['content-type']).toBe('application/json');
		const input = request.postDataJSON();
		calls.push(input);
		if (input.id === '89') return route.fulfill({ status: 403, json: { message: 'Hidden provider error' } });
		if (input.id === '88') return route.fulfill({ json: { items: [{ ...asset, updated: '2026-04-04T10:00:00Z' }] } });
		return route.fulfill({ json: input.startAt ? { items: [other] } : { items: [asset], next: 1 } });
	});
	await page.goto('/login');
	await page.getByRole('button', { name: 'Continue with Atlassian' }).click();
	await expect(page.getByRole('heading', { name: 'My issues' })).toBeVisible();
	await expect.poll(() => probes).toBeGreaterThan(0);
	return { calls, jira };
}

test('Assets searches on demand, pages, opens details and drops results on denial or close', async ({ page }) => {
	const { calls, jira } = await setup(page);
	await sidebar(page).click();
	const modal = dialog(page);
	const input = modal.getByRole('searchbox');
	await expect(input).toBeFocused();
	await input.fill('screen');
	expect(calls).toEqual([]);
	await input.press('Enter');
	await modal.getByRole('button', { name: 'Load more' }).click();
	await expect(modal.getByText('Conference screen')).toBeVisible();
	await modal.getByRole('button', { name: /Office screen/ }).click();
	await expect(modal.getByRole('heading', { name: 'Office screen' })).toBeVisible();
	await expect(modal.getByText('Updated')).toBeVisible();
	await modal.getByRole('button', { name: 'Back to asset search' }).click();
	await expect(modal.getByRole('button', { name: /Office screen/ })).toBeFocused();
	await modal.getByRole('button', { name: /Conference screen/ }).click();
	await expect(modal.getByRole('alert')).toContainText('don’t have access');
	await expect(modal).not.toContainText('Hidden provider error');
	await modal.getByRole('button', { name: 'Back to asset search' }).click();
	await expect(modal.getByText('Office screen')).toHaveCount(0);
	await page.keyboard.press('Escape');
	await expect(modal).toHaveCount(0);
	await page.keyboard.press('ControlOrMeta+k');
	await page.getByRole('dialog', { name: 'Quick find' }).getByRole('textbox').fill('assets');
	await page.getByRole('option', { name: /Search Assets/ }).click();
	await expect(input).toHaveValue('');
	expect(calls).toEqual([{ query: 'screen', startAt: 0 }, { query: 'screen', startAt: 1 }, { id: '88' }, { id: '89' }]);
	expect(jira.writes).toEqual([]);
});

test('Assets ignores an obsolete response after the search text changes', async ({ page }) => {
	await setup(page);
	const slow = Promise.withResolvers<void>();
	const started = Promise.withResolvers<void>();
	const released = Promise.withResolvers<void>();
	await page.route('**/api/assets', async route => {
		if (route.request().postDataJSON().query !== 'previous') return route.fallback();
		started.resolve();
		await slow.promise;
		await route.fulfill({ json: { items: [other] } });
		released.resolve();
	});
	await sidebar(page).click();
	const input = dialog(page).getByRole('searchbox');
	await input.fill('previous');
	await input.press('Enter');
	await started.promise;
	await input.fill('office');
	await input.press('Enter');
	await expect(dialog(page).getByText('Office screen')).toBeVisible();
	slow.resolve();
	await released.promise;
	await expect(dialog(page).getByText('Office screen')).toBeVisible();
	await expect(dialog(page).getByText('Conference screen')).toHaveCount(0);
});

test('Assets entry points stay hidden without the optional grant', async ({ page }) => {
	const { calls } = await setup(page, false);
	await expect(sidebar(page)).toHaveCount(0);
	await page.locator('main [data-key="DEMO-1"]').click();
	await expect(page.getByRole('button', { name: 'Copy DEMO-1', exact: true })).toBeVisible();
	await expect(page.getByRole('group', { name: 'Linked assets' })).toHaveCount(0);
	await page.keyboard.press('ControlOrMeta+k');
	await page.getByRole('dialog', { name: 'Quick find' }).getByRole('textbox').fill('assets');
	await expect(page.getByRole('option', { name: /Search Assets/ })).toHaveCount(0);
	expect(calls).toEqual([]);
});

test.describe('Assets on a phone', () => {
	test.use({ viewport: { width: 382, height: 580 }, isMobile: true, hasTouch: true });
	test('a live issue link opens only the expected workspace and returns to the issue', async ({ page }) => {
		const { calls, jira } = await setup(page);
		await page.locator('main [data-key="DEMO-1"]').tap();
		const link = page.getByRole('button', { name: 'Asset #88' });
		await expect(link).toBeVisible();
		expect(calls).toEqual([]);
		await link.tap();
		await expect(dialog(page).getByRole('heading', { name: 'Office screen' })).toBeInViewport();
		await expect(dialog(page).getByText('IT-88')).toBeInViewport();
		expect(calls).toEqual([{ id: '88', workspaceId }]);
		await dialog(page).getByRole('button', { name: 'Close Assets' }).tap();
		await expect(link).toBeVisible();
		expect(jira.writes).toEqual([]);
	});
});
