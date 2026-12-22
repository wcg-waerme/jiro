import { expect, test, type Page } from '@playwright/test';
import { fakeJira, signIn } from './jira.ts';

test.use({ viewport: { width: 347, height: 525 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });

async function open(page: Page) {
	await signIn(page);
	await page.locator('main [data-key="DEMO-1"]').tap();
	return page.locator('aside');
}

test('compact issue sections and a single-line composer keep tools scrollable beside Send', async ({ page }) => {
	const jira = await fakeJira(page);
	Object.assign(jira.issues[0].fields, {
		parent: jira.issues[1], subtasks: [jira.issues[2]],
		issuelinks: [{ id: '1', type: { outward: 'blocks' }, outwardIssue: jira.issues[3] }]
	});
	jira.webLinks['DEMO-1'] = [{ id: 2, object: { title: 'Release notes', url: 'https://example.org/notes' } }];
	const issue = await open(page);
	await expect(issue.getByRole('button', { name: /Parent.*DEMO-2/ })).toBeVisible();
	for (const [label, add] of [['Sub-issues', 'Add sub-issue'], ['Relationships', 'Link an issue'], ['Web links', 'Add web link']]) {
		const group = issue.getByRole('region', { name: label });
		await expect(group.getByRole('button', { name: add })).toBeVisible();
		const fold = group.getByRole('button', { name: new RegExp('^' + label) });
		await expect(fold).toHaveAttribute('aria-expanded', 'true');
		await fold.tap();
		await expect(fold).toHaveAttribute('aria-expanded', 'false');
		await fold.tap();
	}
	const form = issue.locator('form');
	const editor = form.locator('[contenteditable=true]');
	const send = form.getByRole('button', { name: 'Comment', exact: true });
	const tools = form.getByRole('group', { name: 'Formatting', exact: true });
	await expect(editor).toBeVisible();
	const attach = issue.getByRole('button', { name: 'Attach to issue' });
	await expect(attach).toBeVisible();
	await issue.locator('.tiptap').first().tap();
	await expect(issue.getByRole('button', { name: 'Attach files' })).toBeVisible();
	await expect(attach).toBeHidden();
	await expect(send).toBeHidden();
	await expect(tools).toBeHidden();
	expect((await form.boundingBox())!.height).toBeLessThan(60);
	await editor.tap();
	await expect(tools).toBeVisible();
	await expect(send).toBeDisabled();
	await page.keyboard.type('Keep writing');
	await expect(send).toBeEnabled();
	await tools.evaluate((bar) => { bar.scrollLeft = bar.scrollWidth; });
	expect(await tools.evaluate((bar) => bar.scrollLeft)).toBeGreaterThan(0);
	const bar = (await tools.boundingBox())!, button = (await send.boundingBox())!;
	expect(bar.x + bar.width).toBeLessThanOrEqual(button.x);
	expect(button.y).toBeGreaterThanOrEqual(bar.y);
	expect(button.y + button.height).toBeLessThanOrEqual(bar.y + bar.height + 1);
	expect(await form.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
	await expect(send).toBeInViewport({ ratio: 1 });
	expect(jira.writes).toEqual([]);
});

test('Reply keeps its Jira Cloud thread and draft through a reload and waits for explicit submission', async ({ page }) => {
	const jira = await fakeJira(page);
	const issue = await open(page);
	const editor = issue.locator('form .tiptap');
	const reply = issue.locator('article').getByRole('button', { name: 'Reply', exact: true });
	await editor.fill('Keep this draft');
	await reply.tap();
	await expect(editor).toBeFocused();
	const href = 'https://demo.atlassian.net/browse/DEMO-1?focusedCommentId=c1';
	const target = issue.getByRole('link', { name: 'Replying to Ann Lee' });
	await expect(target).toHaveAttribute('href', href);
	await reply.tap();
	await expect(target).toHaveCount(1);
	await expect(editor.locator('a')).toHaveCount(0);
	await page.reload();
	await expect(editor).toContainText('Keep this draft');
	await expect(target).toHaveAttribute('href', href);
	expect(jira.writes).toEqual([]);
	await issue.getByRole('button', { name: 'Send reply', exact: true }).tap();
	await expect.poll(() => jira.writes.find((w) => w.path.endsWith('/comment'))?.body).toMatchObject({
		parentId: 'c1', body: { content: [{ type: 'paragraph', content: [{ text: 'Keep this draft' }] }] }
	});
	await expect(target).toHaveCount(0);
	const saved = issue.locator('article[data-parent-id="c1"]');
	await expect(saved).toContainText('Keep this draft');
	await expect(saved).not.toContainText('sending…');
});

test('service requests offer one audience choice and no per-comment reply action', async ({ page }) => {
	const jira = await fakeJira(page);
	const fields = jira.issues[0].fields;
	fields.project.projectTypeKey = 'service_desk';
	const current = fields.comment.comments[0];
	Object.assign(current, { jsdPublic: true });
	fields.comment.comments.push({ ...current, id: 'c2', jsdPublic: false } as typeof current);
	const messages: unknown[] = [];
	let available = false;
	await page.route('**/servicedeskapi/request/DEMO-1', (r) => r.fulfill({
		status: available ? 200 : 503, json: { issueKey: 'DEMO-1', serviceDeskId: '4' }
	}));
	await page.route('**/api/2/mypermissions?*', (r) => r.fulfill({ json: { permissions: {
		ADD_COMMENTS: { havePermission: true }, SERVICEDESK_AGENT: { havePermission: true }
	} } }));
	await page.route('**/servicedeskapi/request/DEMO-1/comment', (r) => {
		const payload = r.request().postDataJSON();
		messages.push(payload);
		return r.fulfill({ status: 201, json: { id: 'c3', ...payload } });
	});
	const issue = await open(page);
	await expect(issue.getByText('Could not verify comment access.')).toBeVisible();
	await expect(issue.getByRole('button', { name: 'Write customer reply' })).toHaveCount(0);
	fields.summary = 'Refreshed request';
	available = true;
	await issue.getByRole('button', { name: 'Retry' }).tap();
	await expect(issue.locator('textarea').first()).toHaveValue(fields.summary);
	const note = issue.getByRole('textbox', { name: 'Internal note' });
	const response = issue.getByRole('textbox', { name: 'Customer reply' });
	await expect(issue.locator('article').getByRole('button', { name: /Reply$|Write customer reply|Add internal note/i })).toHaveCount(0);
	await note.fill('Keep this private');
	await issue.getByRole('button', { name: 'Reply to customer' }).tap();
	await expect(response).toBeFocused();
	await expect(response).toHaveText('');
	await response.fill('Public answer');
	await issue.getByRole('button', { name: 'Internal note' }).tap();
	await expect(note).toHaveValue('Keep this private');
	await expect(issue.getByRole('link', { name: 'View source comment' })).toHaveCount(0);
	await issue.getByRole('button', { name: 'Reply to customer' }).tap();
	await expect(response).toHaveText('Public answer');
	expect(messages).toEqual([]);
	await issue.getByRole('button', { name: 'Send reply' }).tap();
	await expect(note).toHaveValue('Keep this private');
	expect(messages).toEqual([{ public: true, body: 'Public answer' }]);
	expect(jira.writes).toEqual([]);
});

test('retrying web links refreshes the issue without replacing either draft', async ({ page }) => {
	const jira = await fakeJira(page);
	let available = false;
	await page.route('**/issue/DEMO-1/remotelink', (r) => available ? r.fallback() : r.fulfill({ status: 503, json: {} }));
	const issue = await open(page);
	const links = issue.getByRole('region', { name: 'Web links' });
	const editor = issue.locator('form .tiptap');
	await editor.fill('Unsent');
	await links.getByRole('button', { name: 'Add web link' }).tap();
	await links.getByLabel('Web link title').fill('Still writing');
	available = true;
	jira.issues[0].fields.summary = 'Refreshed issue';
	await links.getByRole('button', { name: 'Retry' }).tap();
	await expect(issue.locator('textarea').first()).toHaveValue('Refreshed issue');
	await expect(links.getByRole('button', { name: 'Retry' })).toHaveCount(0);
	await expect(links.getByLabel('Web link title')).toHaveValue('Still writing');
	await expect(editor).toHaveText('Unsent');
	expect(jira.writes).toEqual([]);
});

test('a Cloud image without a filename in ADF remains openable when the thumbnail fails', async ({ page }) => {
	const jira = await fakeJira(page);
	const fields = jira.issues[0].fields;
	const id = '3134fbe3-efd7-4c8f-9604-6bd9bf4d62a6';
	Object.assign(fields, { attachment: [{ id: '42', filename: 'report.png', mimeType: 'application/octet-stream', size: 68, created: fields.created }] });
	fields.comment.comments[0].body.content.push({ type: 'mediaSingle', content: [{ type: 'media', attrs: { id, type: 'file' } }] } as never);
	await page.route('**/attachment/**', (route) => {
		const req = route.request();
		if (req.headers()['x-jiro-media-id'] === '1') return route.fulfill({ status: 204, headers: { 'X-Jiro-Media-Id': id } });
		if (req.url().includes('/thumbnail/')) {
			expect(new URL(req.url()).searchParams.get('fallbackToDefault')).toBe('false');
			return route.fulfill({ status: 404 });
		}
		return route.fulfill({
			contentType: 'image/png',
			body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
		});
	});
	const issue = await open(page);
	await expect(issue.getByRole('link', { name: 'Download report.png' })).toHaveAttribute('download', 'report.png');
	const thumb = issue.locator('a[data-image="report.png"] img');
	await expect(thumb).toHaveJSProperty('naturalWidth', 1);
	await expect(issue.locator('article .adf-image img')).toHaveJSProperty('naturalWidth', 1);
	await issue.locator('article .adf-image').tap();
	const viewer = page.getByRole('dialog', { name: 'report.png' });
	await expect(viewer.getByRole('img', { name: 'report.png' })).toHaveJSProperty('naturalWidth', 1);
	await expect(viewer.getByRole('img', { name: 'report.png' })).toHaveCSS('opacity', '1');
	await expect(viewer.getByRole('link', { name: 'Download' })).toHaveAttribute('href', /\/attachment\/content\/42$/);
});
