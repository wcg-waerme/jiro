import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { fakeJira } from './jira.ts';

const site = 'https://demo.atlassian.net';
const legacy = 'demo.atlassian.net:jiro.settings.v1';
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const views = (page: Page) => sidebar(page).getByRole('region', { name: 'Views', exact: true })
	.getByRole('button', { name: /^(Alpha|Zulu)$/ });

async function settings(page: Page) {
	await sidebar(page).getByRole('button', { name: 'demo', exact: true }).click();
	await button(page, 'Personal settings').click();
	const dialog = page.getByRole('dialog', { name: 'Personal settings' });
	await expect(dialog.getByRole('status')).toContainText('Drafts stay on this device');
	return dialog;
}

test('minimized OAuth syncs manual sidebar order and Inbox options across independent logins without Jira writes', async ({ page, browser }) => {
	// Two isolated browsers for the same account share only the synthetic server.
	const rows = new Map<string, { revision: string; value: string }>();
	const saved = (scope: string) => JSON.parse(rows.get(scope)?.value ?? '{}');
	async function login(client: Page, sessionId: string) {
		const jira = await fakeJira(client);
		jira.sessionId = sessionId;
		jira.filters = [{ id: '7', name: 'Zulu', jql: 'project = DEMO' }, { id: '8', name: 'Alpha', jql: 'project = DEMO' }];
		jira.settings.set(legacy, JSON.stringify({ Boards: 'changed' }));
		await client.route('**/api/privacy', route => route.fulfill({ json: { minimize: true, personalSync: true } }));
		await client.route('**/api/oauth', route => route.fulfill({ json: route.request().method() === 'GET' ? { site } : { url: '/login?oauth=finish' } }));
		await client.route('**/api/oauth/finish', route => route.fulfill({ json: {
			user: { id: 'me', name: 'Egor Tester' }, sessionId, site, kind: 'cloud', oauth: true
		} }));
		await client.route('**/api/team-views', route => route.fulfill({ json: [] }));
		await client.route('**/api/personal-settings', route => {
			const req = route.request();
			expect(req.headers()['x-jiro-session']).toBe(sessionId);
			const scope = req.headers()['x-jiro-preference'];
			expect(['sidebar', 'favorites', 'inbox', 'read', 'unread', 'triage']).toContain(scope);
			const current = rows.get(scope) ?? { revision: null, value: null };
			if (req.method() === 'GET') return route.fulfill({ json: current });
			expect(req.method()).toBe('PUT');
			const update = req.postDataJSON();
			if (update.revision !== current.revision) return route.fulfill({ status: 409, json: {} });
			expect(typeof update.value).toBe('string');
			const revision = randomUUID();
			rows.set(scope, { revision, value: update.value });
			return route.fulfill({ json: { revision } });
		});
		await client.goto('/login');
		await button(client, 'Continue with Atlassian').click();
		await expect(views(client)).toHaveCount(2);
		return jira;
	}

	const first = await login(page, 'first-device');
	await expect(views(page)).toHaveText(['Alpha', 'Zulu']);
	await views(page).last().click({ button: 'right' });
	await page.getByRole('option', { name: 'Move up' }).click();
	await expect(views(page)).toHaveText(['Zulu', 'Alpha']);
	await expect.poll(() => saved('sidebar')).toMatchObject({ Views: 'personal', ViewsOrder: ['f-7', 'f-8'], Boards: 'changed' });
	const menu = await settings(page);
	await menu.getByRole('button', { name: 'Inbox settings', exact: true }).click();
	await menu.getByLabel('Show unread first').check();
	await expect.poll(() => saved('inbox')).toMatchObject({ unreadFirst: true });
	await menu.getByRole('button', { name: 'Close settings' }).click();

	const other = await browser.newPage();
	try {
		const second = await login(other, 'second-device');
		await expect(views(other)).toHaveText(['Zulu', 'Alpha']);
		const menu = await settings(other);
		await expect(menu.getByLabel('Sort Views')).toHaveValue('personal');
		await expect(menu.getByLabel('Sort Boards')).toHaveValue('changed');
		await menu.getByRole('button', { name: 'Inbox settings', exact: true }).click();
		await expect(menu.getByLabel('Show unread first')).toBeChecked();
		await menu.getByLabel('Group unreads by').selectOption('space');
		await expect.poll(() => saved('inbox')).toMatchObject({ unreadFirst: true, group: 'space' });
		expect(second.settingsWrites).toEqual([]);
		expect(second.writes).toEqual([]);
	} finally {
		await other.close();
	}

	await page.reload();
	await expect(views(page)).toHaveText(['Zulu', 'Alpha']);
	const reopened = await settings(page);
	await reopened.getByRole('button', { name: 'Inbox settings', exact: true }).click();
	await expect(reopened.getByLabel('Group unreads by')).toHaveValue('space');
	expect(first.settingsWrites).toEqual([]);
	expect(first.writes).toEqual([]);
	expect(first.settings.get(legacy)).toBe(JSON.stringify({ Boards: 'changed' }));
	expect(JSON.stringify([...rows])).not.toMatch(/Zulu|Alpha|project =|Egor|Login button|Ann Lee/);
});
