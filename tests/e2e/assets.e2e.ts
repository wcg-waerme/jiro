import { expect, test, type Page } from '@playwright/test';
import { fakeJira } from './jira.ts';

const site = 'https://demo.atlassian.net';
const workspaceId = '00000000-0000-0000-0000-000000000002';
const asset = { workspaceId, id: '88', key: 'IT-88', label: 'Office screen', type: 'Monitor', schemaId: '4' };
const other = { ...asset, id: '89', key: 'IT-89', label: 'Conference screen' };
const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' }).getByRole('button', { name: 'Objects', exact: true });
const directory = (page: Page) => page.locator('main');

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
	const calls: { tickets?: string }[] = [];
	await page.route('**/api/assets', route => {
		const request = route.request();
		expect(request.method()).toBe('POST');
		expect(request.headers()['x-jiro-session']).toBe(jira.sessionId);
		expect(request.headers()['content-type']).toBe('application/json');
		const input = request.postDataJSON();
		calls.push(input);
		if (input.tickets) return route.fulfill({ json: { issues: [{ key: 'DEMO-1', summary: 'Linked to screen' }] } });
		if (input.anchor) return route.fulfill({ json: { items: input.direction === 'outbound' ? [other] : [] } });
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

test('Objects browses the inventory, pages, restores search and rechecks access on graph navigation', async ({ page }) => {
	const { calls, jira } = await setup(page);
	expect(calls).toEqual([]);
	await sidebar(page).click();
	const main = directory(page);
	const input = main.getByRole('searchbox');
	await expect(main.getByText('Office screen')).toBeVisible();
	expect(calls).toEqual([{ browse: true, startAt: 0 }]);
	await input.fill('screen');
	await input.press('Enter');
	await main.getByRole('button', { name: 'Load more' }).click();
	await expect(main.getByText('Conference screen')).toBeVisible();
	await main.getByRole('button', { name: /Office screen/ }).click();
	await expect(main.getByRole('heading', { name: 'Office screen' })).toBeVisible();
	await expect(main.getByText('Updated')).toBeVisible();
	await main.getByRole('button', { name: /Conference screen/ }).click();
	await expect(main.getByRole('alert')).toContainText('access denied');
	await expect(main).not.toContainText('Hidden provider error');
	await expect(main).not.toContainText('Office screen');
	const back = main.getByRole('button', { name: 'Back', exact: true });
	await back.click();
	await expect(main.getByRole('heading', { name: 'Office screen' })).toBeVisible();
	await back.click();
	await expect(input).toHaveValue('screen');
	await expect(main.getByText('Conference screen')).toBeVisible();
	expect(calls).toContainEqual({ query: 'screen', startAt: 1 });
	expect(calls).toContainEqual({ id: '89', workspaceId });
	expect(jira.writes).toEqual([]);
});

test('only loading the issue list asks for connected tickets and back returns to the object', async ({ page }) => {
	const { calls, jira } = await setup(page);
	await sidebar(page).click();
	const main = directory(page);
	await main.getByRole('button', { name: /Office screen/ }).click();
	const linked = main.getByRole('button', { name: 'Linked issues', exact: true });
	await expect(linked).toBeVisible();
	expect(calls.some(query => query.tickets)).toBe(false);
	await linked.click();
	await main.getByRole('button', { name: /Linked to screen/ }).click();
	await expect(page.getByRole('button', { name: 'Copy DEMO-1', exact: true })).toBeVisible();
	await page.goBack();
	await expect(main.getByRole('heading', { name: 'Office screen' })).toBeVisible();
	expect(jira.writes).toEqual([]);
});

test('the command palette opens the standalone inventory', async ({ page }) => {
	await setup(page);
	await page.keyboard.press('ControlOrMeta+k');
	await page.getByRole('dialog', { name: 'Quick find' }).getByRole('textbox').fill('objects');
	await page.getByRole('option', { name: /Objects/ }).click();
	await expect(directory(page).getByRole('searchbox')).toHaveValue('');
});

test('Objects ignores an obsolete response after the search text changes', async ({ page }) => {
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
	const input = directory(page).getByRole('searchbox');
	await input.fill('previous');
	await input.press('Enter');
	await started.promise;
	await input.fill('office');
	await input.press('Enter');
	await expect(directory(page).getByText('Office screen')).toBeVisible();
	slow.resolve();
	await released.promise;
	await expect(directory(page).getByText('Office screen')).toBeVisible();
	await expect(directory(page).getByText('Conference screen')).toHaveCount(0);
});

test('Objects entry points stay hidden without the optional grant', async ({ page }) => {
	const { calls } = await setup(page, false);
	await expect(sidebar(page)).toHaveCount(0);
	await page.locator('main [data-key="DEMO-1"]').click();
	await expect(page.getByRole('button', { name: 'Copy DEMO-1', exact: true })).toBeVisible();
	await expect(page.getByRole('group', { name: 'Linked objects' })).toHaveCount(0);
	await page.keyboard.press('ControlOrMeta+k');
	await page.getByRole('dialog', { name: 'Quick find' }).getByRole('textbox').fill('objects');
	await expect(page.getByRole('option', { name: /Objects/ })).toHaveCount(0);
	expect(calls).toEqual([]);
});

test.describe('Objects on a phone', () => {
	test.use({ viewport: { width: 382, height: 580 }, isMobile: true, hasTouch: true });
	test('a live issue link opens only the expected workspace and returns to the issue', async ({ page }) => {
		const { calls, jira } = await setup(page);
		await page.locator('main [data-key="DEMO-1"]').tap();
		const link = page.getByRole('button', { name: 'Object #88' });
		await expect(link).toBeVisible();
		expect(calls).toEqual([]);
		await link.tap();
		await expect(directory(page).getByRole('heading', { name: 'Office screen' })).toBeInViewport();
		await expect(directory(page).getByText('IT-88', { exact: true })).toBeInViewport();
		expect(calls[0]).toEqual({ id: '88', workspaceId });
		await directory(page).getByRole('button', { name: 'Back', exact: true }).tap();
		await expect(link).toBeVisible();
		expect(jira.writes).toEqual([]);
	});
});

for (const revoked of [true, false]) {
	test('denied tickets recheck the object and ' + (revoked ? 'withdraw all its details' : 'preserve allowed details'), async ({ page }) => {
		await setup(page);
		const main = directory(page);
		await sidebar(page).click();
		await main.getByRole('button', { name: /Office screen/ }).click();
		await expect(main.getByRole('button', { name: /Conference screen/ })).toBeVisible();
		const check = Promise.withResolvers<void>();
		let reads = 0;
		await page.route('**/api/assets', async route => {
			const input = route.request().postDataJSON();
			if (input.tickets) return route.fulfill({ status: 403, json: {} });
			if (!input.id) return route.fallback();
			reads++;
			await check.promise;
			if (revoked) return route.fulfill({ status: 404, json: {} });
			return route.fallback();
		});
		try {
			await main.getByRole('button', { name: 'Linked issues' }).click();
			await expect(main.getByText('Checking object access…')).toBeVisible();
			await expect(main.getByText('Conference screen')).not.toBeVisible();
			await expect(main.getByText('Office screen').first()).not.toBeVisible();
		} finally { check.resolve(); }
		if (revoked) {
			await expect(main.getByRole('alert')).toContainText('access denied');
			await expect(main).not.toContainText('Office screen');
			await expect(main).not.toContainText('Conference screen');
		} else {
			await expect(main.getByRole('heading', { name: 'Office screen' })).toBeVisible();
			await expect(main.getByText('Linked issues unavailable.')).toBeVisible();
		}
		expect(reads).toBe(1);
	});
}
