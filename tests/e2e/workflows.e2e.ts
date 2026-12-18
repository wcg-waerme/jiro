import { expect, test } from '@playwright/test';
import { fakeJira, signIn } from './jira.ts';

test('a lost confirmation does not post the comment twice or suppress a deliberate repeat', async ({ page }) => {
	const jira = await fakeJira(page);
	await signIn(page);
	await page.locator('main [data-key="DEMO-2"]').click();
	const composer = page.locator('aside form .tiptap');
	const send = page.getByRole('button', { name: 'Comment', exact: true });
	const accepted = () => jira.writes.filter((w) => w.path.endsWith('/comment'));
	jira.dropCommentResponse = true;
	await composer.fill('Still happening');
	await send.click();
	await expect(page.locator('aside article')).toHaveCount(1);
	await expect(page.locator('aside article').getByRole('button', { name: 'Edit comment' })).toBeAttached();
	expect(accepted()).toHaveLength(1);
	await composer.fill('Still happening');
	await send.click();
	await expect.poll(() => accepted().length).toBe(2);
	await page.reload();
	await expect(page.locator('aside article')).toHaveCount(2);
	expect(accepted()).toHaveLength(2);
});

test('Create more keeps context and clears the content only on success', async ({ page }) => {
	const jira = await fakeJira(page);
	await signIn(page);
	await page.locator('main [data-key="DEMO-1"]').waitFor();
	await page.keyboard.press('c');
	const form = page.getByRole('dialog', { name: 'New issue' });
	const title = form.getByLabel('Title');
	const submit = form.getByRole('button', { name: 'Create issue' });
	await expect(form.getByLabel('Type')).toHaveValue('100');
	await form.getByLabel('Create more').check();
	await title.fill('First defect');
	await form.locator('.tiptap').fill('Reproduction');
	jira.refuse = { status: 400, body: { errorMessages: ['Missing field'] } };
	await submit.click();
	await expect(form.getByRole('alert')).toContainText('Missing field');
	await expect(title).toHaveValue('First defect');
	await expect(form.locator('.tiptap')).toHaveText('Reproduction');
	jira.refuse = null;
	await submit.click();
	await expect(form.getByRole('status')).toContainText('DEMO-6 created');
	await expect(title).toBeFocused();
	await expect(title).toHaveValue('');
	await expect(form.locator('.tiptap')).toHaveText('');
	await expect(form.getByLabel('Project')).toHaveValue('DEMO');
	await expect(form.getByLabel('Type')).toHaveValue('100');
	await title.fill('Second defect');
	await form.getByLabel('Create more').uncheck();
	await submit.click();
	await expect(page).toHaveURL(/\/mine\/DEMO-7$/);
	const writes = jira.writes.filter((w) => w.path === 'api/3/issue').map((w) => w.body.fields);
	expect(writes.map((f) => f.summary)).toEqual(['First defect', 'Second defect']);
	expect(writes[1].description).toBeUndefined();
});

test('the latest search wins, keeps its keys on Back, and supports a removable Me filter', async ({ page }) => {
	await fakeJira(page);
	const waiting = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	await page.route('**/search/jql', async (route) => {
		if (route.request().postDataJSON().jql.startsWith('text ~ "export')) {
			waiting.resolve();
			await release.promise;
		}
		await route.fallback();
	});
	await signIn(page);
	await page.getByRole('button', { name: 'Search', exact: true }).click();
	const box = page.getByRole('searchbox', { name: 'Search Jira' });
	await expect(box).toBeFocused();
	await box.fill('export');
	await box.press('Enter');
	await waiting.promise;
	await box.fill('demo-1');
	await box.press('Enter');
	const rows = page.locator('main [data-key]');
	await expect(rows).toHaveCount(1);
	await expect(rows).toHaveAttribute('data-key', 'DEMO-1');
	const late = page.waitForResponse((r) => r.url().endsWith('/search/jql') && r.request().postDataJSON().jql.startsWith('text ~ "export'));
	release.resolve();
	await (await late).finished();
	await page.keyboard.press('ArrowDown');
	await page.keyboard.press('x');
	await expect(rows).toHaveAttribute('aria-pressed', 'true');
	await page.keyboard.press('Escape');
	await rows.click();
	await expect(page).toHaveURL(/\/search\/DEMO-1$/);
	await page.keyboard.press('Escape');
	await expect(box).toHaveValue('demo-1');
	await expect(rows).toHaveAttribute('data-key', 'DEMO-1');
	const mine = page.getByRole('button', { name: 'Assigned to me' });
	await mine.click();
	await expect(box).toHaveValue('key = DEMO-1 AND assignee in (currentUser())');
	await page.getByRole('button', { name: 'Remove Assignee filter' }).click();
	await expect(box).toHaveValue('key = DEMO-1');
	await page.reload();
	await expect(box).toHaveValue('key = DEMO-1');
	await expect(rows).toHaveAttribute('data-key', 'DEMO-1');
});

test('command search places an exact issue key above a newer prefix match', async ({ page }) => {
	const jira = await fakeJira(page);
	jira.issues.unshift({ ...jira.issues[2], key: 'DEMO-10' });
	await signIn(page);
	await page.locator('main [data-key="DEMO-10"]').waitFor();
	await page.keyboard.press('ControlOrMeta+k');
	const box = page.getByPlaceholder('Search issues, views, actions…');
	await box.fill('demo-1');
	await expect(page.getByRole('option').first()).toContainText('Login button');
	await box.press('Enter');
	await expect(page).toHaveURL(/\/mine\/DEMO-1$/);
});

test('a filtered sprint with unseen work cannot be closed from the visible subset', async ({ page }) => {
	const jira = await fakeJira(page);
	jira.scrum = true;
	jira.sprints = [{ id: 8, name: 'Team Sprint', state: 'active' }];
	jira.issues[0].fields.customfield_6 = jira.sprints;
	jira.issues[2].fields.customfield_6 = jira.sprints;
	await signIn(page);
	await page.getByRole('button', { name: 'DEMO board' }).click();
	await page.getByRole('button', { name: 'Display' }).click();
	await page.getByRole('button', { name: 'List', exact: true }).click();
	await page.keyboard.press('Escape');
	await expect(page.getByRole('button', { name: /^Team Sprint 1/ })).toBeVisible();
	page.on('dialog', (d) => d.accept());
	await page.getByRole('button', { name: 'Complete sprint' }).click();
	await page.getByRole('option', { name: 'Backlog' }).click();
	await expect(page.getByText(/Open issues differ/)).toBeVisible();
	expect(jira.writes).toEqual([]);
	await page.getByRole('button', { name: 'Remove Me filter' }).click();
	await expect(page.getByRole('button', { name: /^Team Sprint 2/ })).toBeVisible();
});

test('drafts, last search and queued comments stay with their account on the same site', async ({ page }) => {
	const jira = await fakeJira(page);
	const issue = (key: string) => page.locator('main [data-key="' + key + '"]');
	const reply = page.locator('aside form .tiptap');
	const back = page.locator('aside').getByRole('button', { name: 'Back to list' });
	await signIn(page);
	await issue('DEMO-1').click();
	await reply.fill('Remember this draft');
	await back.click();
	await page.getByRole('button', { name: 'Search', exact: true }).click();
	const box = page.getByRole('searchbox', { name: 'Search Jira' });
	await box.fill('export');
	await box.press('Enter');
	await issue('DEMO-2').click();
	await reply.fill('Awaiting delivery');
	jira.offline = true;
	await reply.press('ControlOrMeta+Enter');
	await expect(page.locator('aside article')).toContainText('Awaiting delivery');
	await expect(reply).toHaveText('');
	const login = '**/api/login';
	const myself = '**/api/2/myself';
	await page.route(myself, (route) => route.fulfill({ json: { accountId: 'alternate', displayName: 'Alternate' } }));
	await page.route(login, (route) => route.fulfill({ json: { user: { id: 'alternate', name: 'Alternate' }, site: 'https://demo.atlassian.net', kind: 'cloud' } }));
	await page.goto('/login');
	jira.offline = false;
	await signIn(page);
	await issue('DEMO-1').click();
	await expect(reply).toHaveText('');
	await back.click();
	await page.getByRole('button', { name: 'Search', exact: true }).click();
	await expect(box).toHaveValue('');
	expect(jira.writes.filter((w) => w.path.endsWith('/comment'))).toHaveLength(0);
	await page.locator('[popovertarget="workspace"]').click();
	await page.getByRole('button', { name: 'Sign out of demo' }).click();
	await expect(page).toHaveURL(/\/login$/);
	await page.unroute(myself);
	await page.unroute(login);
	await page.route(login, (route) => route.fulfill({ json: { user: { id: 'me', name: 'Egor Tester' }, site: 'https://demo.atlassian.net', kind: 'cloud' } }));
	await signIn(page);
	await issue('DEMO-1').click();
	await expect(reply).toHaveText('Remember this draft');
	await expect.poll(() => jira.writes.filter((w) => w.path.endsWith('/comment'))).toHaveLength(1);
});

test('changing feed order keeps the active composer and a late refusal restores its draft after leaving', async ({ page }) => {
	await fakeJira(page);
	const waiting = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	await page.route('**/issue/DEMO-2/comment', async (route) => {
		waiting.resolve();
		await release.promise;
		await route.fulfill({ status: 403, json: { errorMessages: ['Comment denied'] } });
	});
	await signIn(page);
	const row = page.locator('main [data-key="DEMO-2"]');
	await row.click();
	const reply = page.locator('aside form .tiptap');
	await reply.fill('Please keep this');
	await page.getByRole('button', { name: 'Newest first' }).click();
	await expect(reply).toHaveText('Please keep this');
	await reply.press('ControlOrMeta+Enter');
	await waiting.promise;
	await expect(reply).toHaveText('');
	await reply.fill('Another thought');
	await page.locator('aside').getByRole('button', { name: 'Back to list' }).click();
	await expect(row).toBeVisible();
	release.resolve();
	await expect(page.getByText('Comment denied', { exact: false })).toBeVisible();
	await row.click();
	await expect(reply).toContainText('Please keep this');
	await expect(reply).toContainText('Another thought');
});

test('a different login on the same host retires the previous tab before it can flush', async ({ page, context }) => {
	const old = await fakeJira(page);
	await signIn(page);
	await page.locator('main [data-key="DEMO-2"]').click();
	const reply = page.locator('aside form .tiptap');
	await reply.fill('Offline draft');
	old.offline = true;
	await reply.press('ControlOrMeta+Enter');
	await expect(page.locator('aside article')).toContainText('Offline draft');
	await expect(reply).toHaveText('');
	const other = await context.newPage();
	const current = await fakeJira(other);
	await other.route('**/api/login', (route) => route.fulfill({ json: { user: { id: 'alternate', name: 'Alternate' }, sessionId: 'other', site: 'https://demo.atlassian.net', kind: 'cloud' } }));
	await other.route('**/api/2/myself', (route) => route.fulfill({ json: { accountId: 'alternate', displayName: 'Alternate' } }));
	await signIn(other);
	await expect(page).toHaveURL(/\/login$/);
	old.offline = false;
	await page.evaluate(() => window.dispatchEvent(new Event('online')));
	await other.locator('main [data-key="DEMO-2"]').click();
	await expect(other.locator('aside form .tiptap')).toHaveText('');
	expect(old.writes).toEqual([]);
	expect(current.writes).toEqual([]);
});

test('reload during an unacknowledged first POST verifies the submission before replay', async ({ page }) => {
	const jira = await fakeJira(page);
	const release = Promise.withResolvers<void>();
	jira.holdCommentResponse = release.promise;
	await signIn(page);
	await page.locator('main [data-key="DEMO-2"]').click();
	const reply = page.locator('aside form .tiptap');
	const sent = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/DEMO-2/comment'));
	await reply.fill('Before reload');
	await reply.press('ControlOrMeta+Enter');
	expect((await sent).headers()['x-jiro-session']).toBe('demo-login');
	await expect.poll(() => jira.issues[1].fields.comment.comments.length).toBe(1);
	const check = page.waitForResponse((r) => r.url().endsWith('/properties/jiro.submission'));
	try {
		await page.reload();
		expect((await check).ok()).toBe(true);
	} finally {
		release.resolve();
	}
	await expect(page.locator('aside article')).toHaveCount(1);
	await expect(page.locator('aside article')).toContainText('Before reload');
	await expect(reply).toHaveText('');
	expect(jira.writes.filter((w) => w.path.endsWith('/comment'))).toHaveLength(1);
});
