import { expect, test, type Page } from '@playwright/test';
import { fakeJira, signIn } from './jira.ts';

async function open(page: Page) {
	await signIn(page);
	await page.locator('main [data-key="DEMO-1"]').click();
	const issue = page.locator('aside');
	await expect(issue.locator('article[data-comment-id="c1"]')).toBeVisible();
	return issue;
}

test('Cloud threads use paginated comment details, retain their order and flatten only in Activity', async ({ page }) => {
	const jira = await fakeJira(page);
	const ticket = jira.issues[0];
	const [root] = ticket.fields.comment.comments;
	ticket.fields.comment.comments.push(
		{ ...root, id: 'c2', created: '2026-12-02T10:00:00Z' },
		{ ...root, id: 'c3', parentId: 'c1', created: '2026-12-03T10:00:00Z' }
	);
	jira.commentPageSize = 1;
	// No thread information or later pages in the embedded field.
	await page.route('**/api/3/issue/DEMO-1?*', (r) => r.fulfill({ json: {
		...ticket, fields: { ...ticket.fields, comment: { comments: [root], total: ticket.fields.comment.comments.length } }
	} }));
	const last = page.waitForResponse((r) => /\/DEMO-1\/comment\?.*startAt=2$/.test(r.url()));
	const issue = await open(page);
	expect((await last).ok()).toBe(true);
	const order = () => issue.locator('article').evaluateAll((nodes) => nodes.map((node) => node.dataset.commentId));
	await expect.poll(order).toEqual(['c2', 'c1', 'c3']);
	await issue.getByRole('button', { name: 'Newest first' }).click();
	await expect.poll(order).toEqual(['c1', 'c3', 'c2']);
	await issue.getByRole('combobox', { name: 'Show' }).selectOption('activity');
	await expect.poll(order).toEqual(['c1', 'c2', 'c3']);
	await issue.locator('article[data-comment-id="c3"]').getByRole('button', { name: 'Reply' }).click();
	await expect(issue.getByRole('link', { name: 'Replying to Ann Lee' })).toHaveAttribute('href', /focusedCommentId=c1$/);
	const editor = issue.locator('form .tiptap');
	await editor.fill('Keep this text');
	await issue.getByRole('button', { name: 'Cancel reply' }).click();
	await expect(editor).toHaveText('Keep this text');
	await expect(issue.getByRole('button', { name: 'Comment', exact: true })).toBeEnabled();
	expect(jira.writes).toEqual([]);
});

test('offline Cloud reply survives reload and a lost acknowledgment without duplicate POST', async ({ page }) => {
	const jira = await fakeJira(page);
	const issue = await open(page);
	await issue.locator('article').getByRole('button', { name: 'Reply' }).click();
	const editor = issue.locator('form .tiptap');
	await editor.fill('From the train');
	jira.offline = true;
	await editor.press('ControlOrMeta+Enter');
	const reply = issue.locator('article[data-parent-id="c1"]');
	await expect(reply).toContainText('sending…');
	await expect(editor).toHaveText('');
	expect(jira.writes).toEqual([]);
	jira.offline = false;
	jira.dropCommentResponse = true;
	await page.reload();
	const posts = () => jira.writes.filter((w) => w.path.endsWith('/comment'));
	await expect.poll(posts).toHaveLength(1);
	expect(posts()[0].body).toMatchObject({ parentId: 'c1', properties: [{ key: 'jiro.submission' }] });
	await page.evaluate(() => window.dispatchEvent(new Event('online')));
	await expect(reply).toContainText('From the train');
	await expect(reply).not.toContainText('sending…');
	await page.reload();
	await expect(reply).toHaveCount(1);
	await expect(editor).toHaveText('');
	expect(posts()).toHaveLength(1);
});

test('a Cloud site ignoring parentId gets one POST and the saved placement is shown', async ({ page }) => {
	const jira = await fakeJira(page);
	jira.ignoreCommentParent = true;
	const issue = await open(page);
	await issue.locator('article').getByRole('button', { name: 'Reply' }).click();
	const editor = issue.locator('form .tiptap');
	await editor.fill('Verify the placement');
	await editor.press('ControlOrMeta+Enter');
	await expect(page.getByRole('alert')).toContainText('outside the selected thread');
	await expect(issue.locator('article').filter({ hasText: 'Verify the placement' })).toHaveCount(1);
	await expect(issue.locator('article[data-parent-id]')).toHaveCount(0);
	await expect(editor).toHaveText('');
	expect(jira.writes.filter((w) => w.path.endsWith('/comment'))).toHaveLength(1);
});

test('a rejected Cloud reply stays with its original draft and never falls back to a public POST', async ({ page }) => {
	const jira = await fakeJira(page);
	const issue = await open(page);
	let attempts = 0;
	await page.route('**/DEMO-1/comment', (r) => {
		attempts++;
		return r.fulfill({ status: 400, json: { errorMessages: ['Threaded replies unavailable'] } });
	});
	await issue.locator('article').getByRole('button', { name: 'Reply' }).click();
	const editor = issue.locator('form .tiptap');
	await editor.fill('Keep my reply');
	await editor.press('ControlOrMeta+Enter');
	await expect(page.getByRole('alert')).toContainText('Threaded replies unavailable');
	await expect(editor).toHaveText('Keep my reply');
	await page.reload();
	await expect(issue.getByRole('link', { name: 'Replying to Ann Lee' })).toBeVisible();
	await expect(editor).toHaveText('Keep my reply');
	// Access changed while the composer was open. The next preflight must stop the write.
	jira.issues[0].fields.comment.comments[0].visibility = { type: 'role', value: 'Agents' };
	await editor.press('ControlOrMeta+Enter');
	await expect(page.getByRole('alert')).toContainText('visibility changed');
	await expect(editor).toHaveText('Keep my reply');
	expect(attempts).toBe(1);
	expect(jira.writes).toEqual([]);
});
