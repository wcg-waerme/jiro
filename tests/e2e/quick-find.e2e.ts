import { expect, test, type Page } from '@playwright/test';
import { fakeJira, signIn } from './jira.ts';

async function quickFind(page: Page) {
	await signIn(page);
	await page.locator('main [data-key="DEMO-1"]').waitFor();
	await page.keyboard.press('ControlOrMeta+k');
	const dialog = page.getByRole('dialog', { name: 'Quick find' });
	const box = dialog.getByRole('textbox');
	await expect(box).toBeFocused();
	return {
		dialog, box,
		group: (name: string) => dialog.getByRole('group', { name, exact: true }),
		selected: dialog.getByRole('option', { selected: true })
	};
}

test('Quick find closes with the session even when loading the sign-in page fails', async ({ page, context }) => {
	await fakeJira(page);
	const { dialog } = await quickFind(page);
	await page.route('**/login', (route) => route.abort('aborted'));
	const other = await context.newPage();
	const jira = await fakeJira(other);
	jira.sessionId = 'new-session';
	const retired = page.waitForRequest('**/login');
	await signIn(other);
	await retired;
	await expect(dialog).toHaveCount(0);
	await page.keyboard.press('ControlOrMeta+k');
	await expect(dialog).toHaveCount(0);
});

test('Quick find separates spaces, views, boards, releases and navigation even with many matching views', async ({ page }) => {
	const jira = await fakeJira(page);
	jira.scrum = true;
	jira.filters = Array.from({ length: 6 }, (_, n) => ({ id: String(100 + n), name: `Demo view ${n}`, jql: 'project = DEMO' }));
	for (const issue of jira.issues) Object.assign(issue.fields.project, {
		name: 'Launch area', avatarUrls: { '32x32': 'https://demo.atlassian.net/rest/api/2/avatar/123' }
	});
	await page.route('**/api/2/avatar/123', (route) => route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg"/>' }));
	await page.route('**/api/2/project/DEMO/versions', (route) => route.fulfill({ json: [{ id: '20', name: 'Demo 2.0' }] }));
	await page.route('**/api/2/filter/search?*', (route) => route.fulfill({
		json: { values: [jira.filters[0], { id: '900', name: 'Demo planning', jql: 'project = DEMO', sharePermissions: [{ type: 'group' }] }] }
	}));
	const { box, group, selected } = await quickFind(page);
	await expect(group('Actions').getByRole('option', { name: /New issue/ }).locator('svg')).toBeVisible();
	await box.fill('inbox');
	await expect(group('Navigation').getByRole('option', { name: 'Inbox' }).locator('svg')).toBeVisible();
	await box.fill('demo');
	await expect(group('Boards').getByRole('option', { name: 'DEMO board' }).locator('svg')).toBeVisible();
	await expect(group('Releases').getByRole('option', { name: /Demo 2.0/ }).locator('svg')).toBeVisible();
	await expect(group('Views').getByRole('option', { name: /Demo planning.*Shared/ }).locator('svg')).toBeVisible();
	await expect(group('Views').getByRole('option', { name: /Demo view 0/ })).toHaveCount(1);
	await expect(group('Views')).not.toContainText('Launch area');
	const space = group('Spaces').getByRole('option', { name: /Launch area.*DEMO/ });
	await expect(space.locator('img')).toHaveAttribute('src', '/api/jira/demo.atlassian.net/api/2/avatar/123');
	await expect(selected).toContainText('Launch area');
	await group('Releases').getByRole('option').scrollIntoViewIfNeeded();
	await box.fill('');
	await expect(group('Recent').getByRole('option').first()).toBeInViewport();
	await box.fill('launch');
	await space.click();
	await expect(page).toHaveURL(/\/p-DEMO$/);
});

test('Quick find opens a catalog space without cached issues', async ({ page }) => {
	await fakeJira(page);
	const { box, group } = await quickFind(page);
	await box.fill('ops');
	const result = group('Spaces').getByRole('option', { name: /Operations.*OPS/ });
	await expect(result).toBeVisible();
	await result.click();
	await expect(page).toHaveURL(/\/p-OPS$/);
	await expect(page.getByRole('heading', { name: 'Operations' })).toBeVisible();
});

test('Quick find combines cached and late Jira issues without moving keyboard selection to another result', async ({ page }) => {
	const jira = await fakeJira(page);
	jira.filters = [{ id: '82', name: 'Export queue', jql: 'project = DEMO' }];
	const release = Promise.withResolvers<void>();
	await page.route('**/search/jql', async (route) => {
		if (!route.request().postDataJSON().jql.startsWith('text ~ "export')) return route.fallback();
		await release.promise;
		const cached = jira.issues[1];
		const more = Array.from({ length: 12 }, (_, n) => ({ ...cached, key: `DEMO-${20 + n}` }));
		await route.fulfill({ json: { issues: [cached, ...more], isLast: true } });
	});
	const { dialog, box, group, selected } = await quickFind(page);
	await box.fill('export');
	await expect(group('Views')).toContainText('Export queue');
	await expect(selected).toContainText('DEMO-2');
	await box.press('ArrowDown');
	await expect(selected).toHaveText('Export queue');
	release.resolve();
	await expect(group('Issues').getByRole('option')).toHaveCount(13);
	await expect(dialog.getByRole('heading', { name: 'Issues' })).toHaveCount(1);
	await expect(group('Issues').getByRole('img', { name: 'Bug' }).first()).toBeVisible();
	await expect(selected).toHaveText('Export queue');
	await expect(selected).toBeInViewport();
	await expect(box).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(page).toHaveURL(/\/f-82$/);
});

test('Quick find ignores a stale reply for a repeated query and opens the hovered shared view without starring it', async ({ page }) => {
	const jira = await fakeJira(page);
	const waiting = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	let first = true;
	await page.route('**/api/2/filter/search?*', async (route) => {
		const stale = first;
		first = false;
		if (stale) {
			waiting.resolve();
			await release.promise;
		}
		const values = stale ? [{ id: '31', name: 'Ocean obsolete' }] : [{ id: '32', name: 'Ocean east' }, { id: '33', name: 'Ocean west' }];
		await route.fulfill({ json: { values: values.map((v) => ({ ...v, jql: 'project = DEMO' })) } });
	});
	const { box, group, selected } = await quickFind(page);
	await box.fill('ocean');
	await waiting.promise;
	await box.fill('x');
	await box.fill('ocean');
	await group('Views').getByRole('option', { name: /Ocean west/ }).hover();
	await expect(selected).toContainText('Ocean west');
	const late = page.waitForResponse((response) => response.url().includes('/filter/search?'));
	release.resolve();
	await (await late).finished();
	await expect(group('Views')).not.toContainText('Ocean obsolete');
	await page.keyboard.press('Enter');
	await expect(page).toHaveURL(/\/f-33$/);
	expect(jira.writes.filter((w) => w.path.includes('filter'))).toEqual([]);
});
