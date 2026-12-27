import { expect, test, type Page } from '@playwright/test';
import { fakeJira } from './jira.ts';

const site = 'https://demo.atlassian.net';
const url = site + '/wiki/spaces/TEAM/pages/42/Review?src=mail#intro';

async function openIssue(page: Page, confluence = true, issueWrites = true, target = url) {
	const jira = await fakeJira(page);
	jira.webLinks['DEMO-1'] = [
		{ id: 1, object: { title: 'Review', url: target }, globalId: 'managed' },
		{ id: 2, object: { title: 'External', url: url.replace('demo.', 'other.') } }
	];
	await page.route('**/api/oauth', route => route.fulfill({ json: route.request().method() === 'GET'
		? { site, features: { planning: true, write: true, assets: true, confluence, issueWrites, renew: false } }
		: { url: '/login?oauth=finish' } }));
	await page.route('**/api/oauth/finish', route => route.fulfill({ json: {
		user: { id: 'me', name: 'Egor Tester' }, sessionId: jira.sessionId, site, kind: 'cloud', oauth: true
	} }));
	await page.route('**/api/team-views', route => route.fulfill({ json: [] }));
	await page.goto('/login');
	await page.getByRole('button', { name: 'Continue with Atlassian' }).click();
	await page.locator('main [data-key="DEMO-1"]').click();
	const links = page.getByRole('region', { name: 'Web links' });
	await expect(links.getByRole('link', { name: /Review/ })).toHaveAttribute('href', target);
	return { jira, preview: links.getByRole('button', { name: /Preview document/ }) };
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
	const dialog = page.getByRole('dialog', { name: 'Document preview' });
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
		await expect(page.getByRole('dialog', { name: 'Document preview' })).toHaveCount(0);
	} finally { pending.resolve(); }
	await expect(page.getByText('Hidden text')).toHaveCount(0);
});

test('disabled Confluence keeps ordinary issue links without a preview control', async ({ page }) => {
	const { preview } = await openIssue(page, false);
	await expect(preview).toHaveCount(0);
});

test('a permission change in a visible tab offers one workspace sign-in and guards inline edits', async ({ page }) => {
	const { preview } = await openIssue(page);
	await page.route('**/api/confluence', route => route.fulfill({ status: 428, json: {} }));
	await preview.click();
	const login = page.getByRole('button', { name: 'Sign in with Atlassian', exact: true });
	await expect(login).toBeVisible();
	await expect(preview).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Objects', exact: true })).toHaveCount(0);
	await page.getByRole('button', { name: 'Add web link' }).click();
	const field = page.getByLabel('Web link URL');
	const url = 'https://example.org/page';
	await field.fill(url);
	let confirmed = false;
	page.once('dialog', async prompt => {
		confirmed = prompt.type() === 'confirm' && prompt.message().includes('Unsubmitted changes');
		await prompt.dismiss();
	});
	await login.click();
	expect(confirmed).toBe(true);
	await expect(field).toHaveValue(url);

	const pending = Promise.withResolvers<void>();
	await page.route('**/api/oauth', async route => {
		await pending.promise;
		return route.fulfill({ json: { url: '/login?oauth=finish' } });
	});
	page.once('dialog', prompt => prompt.accept());
	const sending = page.waitForRequest(request => request.url().endsWith('/api/oauth') && request.method() === 'POST');
	await login.click();
	await sending;
	await field.fill(url + '/new');
	pending.resolve();
	await expect(page.getByText(/Finish pending changes/)).toBeVisible();
	await expect(field).toHaveValue(url + '/new');
});

async function documents(page: Page) {
	const primary = { id: '42', title: 'Review plan', spaceId: '7' };
	const child = { id: '84', title: 'Release checklist', spaceId: '7', parentId: '42' };
	let allowed = true;
	const calls: { title?: string }[] = [];
	await page.route('**/api/confluence', route => {
		const input = route.request().postDataJSON();
		calls.push(input);
		if (!allowed) return route.fulfill({ status: 403, json: {} });
		if (input.list) return route.fulfill({ json: { items: input.title ? [child] : [primary, child] } });
		const marks = [{ type: 'link', attrs: { href: site + '/wiki/spaces/DOC/pages/84/Checklist' } }];
		const text = input.id === '42' ? { type: 'text', text: 'Read more', marks } : { type: 'text', text: 'Review dates' };
		const body = { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [text] }] };
		return route.fulfill({ json: { ...(input.id === '42' ? primary : child), body, partial: false } });
	});
	const { jira } = await openIssue(page, true, true, url.split('#')[0]);
	return { jira, calls, deny: () => { allowed = false; } };
}

test('document links, page hierarchy and scoped browsing keep access checks and stay in Jiro', async ({ page }) => {
	const { jira, calls, deny } = await documents(page);
	const main = page.locator('main');
	await page.getByRole('region', { name: 'Web links' }).getByRole('link', { name: /Review/ }).click();
	await expect(page).toHaveURL(/\/documents#42$/);
	await main.getByRole('link', { name: 'Read more' }).click();
	await expect(main.getByText('Review dates')).toBeVisible();
	await main.getByRole('button', { name: 'Parent doc' }).click();
	await expect(main.getByRole('heading', { name: 'Review plan' })).toBeVisible();
	await main.getByRole('button', { name: 'Space documents' }).click();
	await main.getByRole('button', { name: /Release checklist/ }).click();
	await expect(main.getByText('Review dates')).toBeVisible();
	expect(calls).toContainEqual({ list: true, spaceId: '7' });
	deny();
	await main.getByRole('button', { name: 'Refresh documents' }).click();
	await expect(main.getByRole('alert')).toContainText('access denied');
	await expect(main).not.toContainText('Review dates');
	await expect(main).not.toContainText('Release checklist');
	await expect(main.getByRole('link', { name: 'Open original' })).toHaveAttribute('href', site + '/wiki/pages/viewpage.action?pageId=84');
	expect(jira.writes).toEqual([]);
});

test('picking a document prepares a generic issue link and only explicit submission shares it', async ({ page }) => {
	const { jira, calls } = await documents(page);
	await page.getByRole('button', { name: 'Link document' }).click();
	const dialog = page.getByRole('dialog', { name: 'Link document' });
	const input = dialog.getByRole('searchbox');
	await input.fill('Release checklist');
	await input.press('Enter');
	await expect.poll(() => calls.some(call => call.title === 'Release checklist')).toBe(true);
	await dialog.getByRole('button', { name: /Release checklist/ }).click();
	const url = site + '/wiki/pages/viewpage.action?pageId=84';
	await expect(page.getByLabel('Web link URL')).toHaveValue(url);
	await expect(page.getByLabel('Web link title')).toHaveValue('Document');
	expect(jira.writes).toEqual([]);
	await page.getByRole('button', { name: 'Add link', exact: true }).click();
	await expect.poll(() => jira.webLinks['DEMO-1'].find(link => link.object.url === url)?.object.title).toBe('Document');
});

test('Docs in Quick find opens Documents and accepts a same-site page link', async ({ page }) => {
	const { jira } = await documents(page);
	await page.keyboard.press('ControlOrMeta+k');
	await page.getByRole('dialog', { name: 'Quick find' }).getByRole('textbox').fill('docs');
	await page.getByRole('option', { name: /Documents/ }).click();
	const main = page.locator('main');
	const input = main.getByRole('searchbox', { name: 'Search documents' });
	await input.fill(site + '/wiki/pages/viewpage.action?pageId=84');
	await input.press('Enter');
	await main.getByRole('button', { name: /Release checklist/ }).click();
	await expect(main.getByText('Review dates')).toBeVisible();
	expect(jira.writes).toEqual([]);
});

test('a read-only Documents session keeps preview without offering to publish a link', async ({ page }) => {
	const { preview } = await openIssue(page, true, false);
	await expect(preview).toBeVisible();
	await expect(page.getByRole('button', { name: 'Link document' })).toHaveCount(0);
});

test.describe('Documents on a phone', () => {
	test.use({ viewport: { width: 382, height: 580 }, isMobile: true, hasTouch: true });
	test('a reader opens in place and returns to the issue', async ({ page }) => {
		const { jira } = await documents(page);
		const link = page.getByRole('region', { name: 'Web links' }).getByRole('link', { name: /Review/ });
		await link.tap();
		const main = page.locator('main');
		await expect(main.getByRole('heading', { name: 'Review plan' })).toBeInViewport();
		await expect(main.getByRole('link', { name: 'Read more' })).toBeInViewport();
		await main.getByRole('button', { name: 'Back', exact: true }).tap();
		await expect(link).toBeVisible();
		expect(jira.writes).toEqual([]);
	});
});
