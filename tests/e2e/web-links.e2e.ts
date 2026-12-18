import { expect, test } from '@playwright/test';
import { fakeJira, signIn } from './jira.ts';

test('web links belong to Jira and survive a cleared browser', async ({ page }) => {
	const jira = await fakeJira(page);
	await signIn(page);
	const issue = page.locator('main [data-key="DEMO-1"]');
	await issue.click();
	const section = page.getByRole('region', { name: 'Web links' });
	await section.getByRole('button', { name: 'Add web link' }).click();
	const url = 'https://example.com/doc?id=3#part';
	await section.getByLabel('Web link URL').fill(url);
	await section.getByLabel('Web link title').fill('Design notes');
	const add = section.getByRole('button', { name: 'Add link' });
	jira.refuse = { status: 403, body: { errorMessages: ['No link permission'] } };
	await add.click();
	await expect(section.getByRole('alert')).toHaveText('No link permission');
	await expect(section.getByLabel('Web link URL')).toHaveValue(url);
	jira.refuse = null;
	await add.click();
	await expect(section.getByRole('link', { name: /Design notes/ })).toHaveAttribute('href', url);
	expect(jira.webLinks['DEMO-1']).toEqual([{ id: 1, object: { title: 'Design notes', url } }]);
	// Sign out to clear this account's cache, then reopen from a new session.
	await page.getByRole('button', { name: 'Back to list' }).click();
	await page.locator('[popovertarget="workspace"]').click();
	await page.getByRole('button', { name: 'Sign out of demo' }).click();
	await expect(page).toHaveURL(/\/login$/);
	await signIn(page);
	await issue.click();
	await section.getByRole('button', { name: 'Edit web link Design notes' }).click();
	await section.getByLabel('Web link title').fill('Updated');
	await section.getByRole('button', { name: 'Save link' }).click();
	await expect(section.getByRole('link', { name: /Updated/ })).toBeVisible();
	page.once('dialog', (d) => d.accept());
	await section.getByRole('button', { name: 'Remove web link Updated' }).click();
	await expect(section.getByRole('link')).toHaveCount(0);
	expect(jira.webLinks['DEMO-1']).toHaveLength(0);
	expect(jira.writes.filter((w) => w.path.includes('remotelink')).map((w) => w.method)).toEqual(['POST', 'PUT', 'DELETE']);
});

test('app deep links open from the ticket and unsafe destinations never become anchors', async ({ page }) => {
	await page.setViewportSize({ width: 347, height: 525 });
	const jira = await fakeJira(page);
	jira.webLinks['DEMO-2'] = [
		{ id: 77, object: { title: 'Untrusted', url: 'javascript:alert(1)' } },
		{ id: 78, object: { title: 'Integration', url: 'https://example.com/wiki' }, globalId: 'managed' }
	];
	await signIn(page);
	await page.locator('main [data-key="DEMO-2"]').click();
	const section = page.getByRole('region', { name: 'Web links' });
	await expect(section.getByText('Untrusted', { exact: false })).toBeVisible();
	await expect(section.getByRole('link', { name: /Untrusted/ })).toHaveCount(0);
	await expect(section.getByRole('button', { name: /Edit web link Integration/ })).toHaveCount(0);
	await section.getByRole('button', { name: 'Add web link' }).click();
	await section.getByLabel('Web link URL').fill('https://user:pass@example.com');
	await section.getByRole('button', { name: 'Add link' }).click();
	await expect(section.getByRole('alert')).toContainText('without credentials');
	await section.getByLabel('Web link URL').fill('linear://example/issue/ABC-1');
	await section.getByLabel('Web link title').fill('Open issue');
	await section.getByRole('button', { name: 'Add link' }).click();
	await expect(section.getByRole('link', { name: /Open issue/ })).toHaveAttribute('href', 'linear://example/issue/ABC-1');
	expect(jira.writes).toHaveLength(1);
	expect(await section.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});
