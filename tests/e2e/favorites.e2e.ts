import { expect, test } from '@playwright/test';
import { fakeJira, signIn } from './jira.ts';

test('Favorites: a Jira filter stays saved after its star is removed, also after a reload', async ({ page }) => {
	const jira = await fakeJira(page);
	jira.filters = [{ id: '81', name: 'Exports', jql: 'project = DEMO' }];
	jira.favoriteFilters.add('81');
	await signIn(page);
	const favorites = page.getByRole('region', { name: 'Favorites' });
	const filters = page.getByRole('region', { name: 'Filters', exact: true });
	await favorites.getByRole('button', { name: 'Exports' }).click({ button: 'right' });
	await page.getByRole('option', { name: 'Remove from Favorites' }).click();
	await expect(favorites.getByRole('button', { name: 'Exports' })).toHaveCount(0);
	expect(jira.favoriteFilters.size).toBe(0);
	expect(jira.filters).toHaveLength(1);
	await page.reload();
	const saved = filters.getByRole('button', { name: 'Exports' });
	await saved.click();
	await expect(page.getByRole('heading', { name: 'Exports' })).toBeVisible();
	await saved.click({ button: 'right' });
	await page.getByRole('option', { name: 'Add to Favorites' }).click();
	await expect(favorites.getByRole('button', { name: 'Exports' })).toBeVisible();
	expect(jira.favoriteFilters.has('81')).toBe(true);
	expect(jira.writes.filter((w) => w.path.includes('filter')).map((w) => w.method + ' ' + w.path)).toEqual([
		'DELETE api/2/filter/81/favourite', 'PUT api/2/filter/81/favourite'
	]);
});

test('Favorites: a personal folder and a space reload from Jira, and a refused change leaves both intact', async ({ page }) => {
	const jira = await fakeJira(page);
	await signIn(page);
	const nav = page.getByRole('navigation', { name: 'Sidebar' });
	const favorites = nav.getByRole('region', { name: 'Favorites' });
	await nav.getByRole('button', { name: 'New folder' }).click();
	const name = page.getByRole('textbox', { name: 'Folder name' });
	await name.fill('Today');
	await name.press('Enter');
	const folder = favorites.getByRole('button', { name: 'Today' });
	await expect(folder).toBeVisible();
	await nav.getByRole('button', { name: 'Demo project', exact: true }).click({ button: 'right' });
	await page.getByRole('option', { name: 'Add to Favorites' }).click();
	const pinned = favorites.getByRole('button', { name: 'Demo project', exact: true });
	await pinned.click({ button: 'right' });
	await page.getByRole('option', { name: 'Move to Today' }).click();
	await expect.poll(() => jira.favoritePreferences.get('demo.atlassian.net')).toBe('[[""],["Today","p-DEMO"]]');
	await page.reload();
	await expect(pinned).toBeVisible();
	await folder.click();
	await expect(pinned).toHaveCount(0);
	await folder.click();
	jira.refuse = { status: 403, body: {} };
	await pinned.click({ button: 'right' });
	await page.getByRole('option', { name: 'Remove from Favorites' }).click();
	await expect(nav.getByRole('alert')).toContainText('403');
	await expect(pinned).toBeVisible();
	jira.refuse = null;
	await folder.click({ button: 'right' });
	await page.getByRole('option', { name: 'Remove folder, keep favorites' }).click();
	await expect(folder).toHaveCount(0);
	await expect(pinned).toBeVisible();
});

test.describe('Favorites on a phone', () => {
	test.use({ viewport: { width: 382, height: 580 }, isMobile: true, hasTouch: true, contextOptions: { reducedMotion: 'reduce' } });

	test('the ellipsis opens actions without navigating or selecting text', async ({ page }) => {
		const jira = await fakeJira(page);
		jira.filters = [{ id: '7', name: 'Exports', jql: 'project = DEMO' }];
		await signIn(page);
		await page.getByRole('button', { name: 'Menu', exact: true }).tap();
		const sidebar = page.getByRole('navigation', { name: 'Sidebar' });
		const row = sidebar.getByRole('group', { name: 'Exports' });
		await row.getByRole('button', { name: 'More actions' }).tap();
		await page.getByRole('option', { name: 'Add to Favorites' }).tap();
		await expect(sidebar.getByRole('region', { name: 'Favorites' })).toContainText('Exports');
		await expect(page.getByRole('heading', { name: 'My issues' })).toBeVisible();
		expect(await page.evaluate(() => getSelection()?.toString())).toBe('');
	});
});
