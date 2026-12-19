// The app's main paths in a browser, against the fake Jira of jira.ts: nothing here reaches a real one.
import { expect, test, type Page } from '@playwright/test';
import { fakeJira, signIn } from './jira.ts';

const row = (page: Page, key: string) => page.locator(`main [data-key="${key}"]`);
const picker = (page: Page) => page.locator('[role=dialog]').filter({ has: page.locator('[role=listbox]') });
const detail = (page: Page) => page.locator('aside');

test('sign in, then the list from Jira', async ({ page }) => {
	await fakeJira(page);
	await signIn(page);
	await expect(row(page, 'DEMO-1')).toContainText('Login button does nothing');
	await expect(page.getByRole('button', { name: /Open 2/ })).toBeVisible();
	await expect(page.getByRole('button', { name: /In Development 2/ })).toBeVisible();
	// grouped by status; Done's are folded
	await expect(row(page, 'DEMO-5')).toHaveCount(0);
});

test('list and board, Display grouping, Filter', async ({ page }) => {
	await fakeJira(page);
	await signIn(page);
	await row(page, 'DEMO-1').waitFor();

	await page.keyboard.press('g');
	await page.keyboard.press('b');
	await expect(page.locator('section[aria-label="In Development"] [data-key]')).toHaveCount(2);
	await page.keyboard.press('g');
	await page.keyboard.press('l');
	await expect(page.locator('section[aria-label="In Development"]')).toHaveCount(0);

	await page.getByRole('button', { name: 'Display' }).click();
	await page.getByLabel('Grouping').selectOption('assignee');
	await expect(page.getByRole('button', { name: /Egor Tester 3/ })).toBeVisible();
	await page.getByLabel('Grouping').selectOption('cat');
	await page.keyboard.press('Escape');

	await page.getByRole('button', { name: 'Filter', exact: true }).click();
	await picker(page).getByRole('option', { name: /^Status\s*\d?$/ }).click();
	await picker(page).getByRole('option', { name: /In Development/ }).click();
	await expect(page.locator('main [data-key]')).toHaveCount(2);
	// Back at the top level, Status shows the selected value and Clear filters drops it.
	await picker(page).getByRole('button', { name: 'Back' }).click();
	await expect(picker(page).getByRole('option', { name: 'Status · In Development' })).toBeVisible();
	await picker(page).getByRole('option', { name: 'Clear filters' }).click();
	// typed at the top: a value of any kind, no need to open its kind first
	await picker(page).getByRole('textbox').fill('frontend');
	await expect(picker(page).getByRole('option', { name: /^frontend/ })).toBeVisible();
	await expect(picker(page).getByRole('option', { name: 'Status' })).toHaveCount(0);
	await expect(row(page, 'DEMO-1')).toBeVisible();
	// the site's Team field: its teams, as the view's issues have them
	await picker(page).getByRole('textbox').fill('');
	await picker(page).getByRole('option', { name: 'Team' }).click();
	await picker(page).getByRole('option', { name: /^Lyra/ }).click();
	await expect(page.locator('main [data-key]')).toHaveCount(1);
	await expect(row(page, 'DEMO-1')).toBeVisible();
	// and its Reviewer field: who reviews the view's issues
	await picker(page).getByRole('option', { name: /^Lyra/ }).click();
	await picker(page).getByRole('button', { name: 'Back' }).click();
	await picker(page).getByRole('option', { name: 'Reviewer' }).click();
	await picker(page).getByRole('option', { name: /Ann Lee/ }).click();
	await expect(page.locator('main [data-key]')).toHaveCount(1);
	await expect(row(page, 'DEMO-3')).toBeVisible();
});

test('timeline: a bar from the start date to the due date, the undated folded at the end', async ({ page }) => {
	const jira = await fakeJira(page);
	await signIn(page);
	await row(page, 'DEMO-1').waitFor();
	await page.keyboard.press('g');
	await page.keyboard.press('t');
	await expect(row(page, 'DEMO-2').getByTitle('Nov 25 – Dec 1')).toBeVisible();
	await expect(row(page, 'DEMO-1')).toHaveCount(0);
	await page.getByRole('button', { name: /No dates 4/ }).click();
	await expect(row(page, 'DEMO-1')).toBeVisible();
	// from Display too, which stays open while the timeline scrolls itself to today
	await page.keyboard.press('g');
	await page.keyboard.press('l');
	await page.getByRole('button', { name: 'Display' }).click();
	await page.getByRole('dialog', { name: 'Display' }).getByRole('button', { name: 'Timeline' }).click();
	await expect(row(page, 'DEMO-2')).toBeVisible();
	await expect(page.getByRole('dialog', { name: 'Display' })).toBeVisible();
	// a row's assignee and status change from here, as in the list
	await page.getByRole('dialog', { name: 'Display' }).getByRole('button', { name: 'Assignee' }).click();
	await page.keyboard.press('Escape');
	await row(page, 'DEMO-2').locator('[data-prop="assignee"]').click();
	await expect(page).not.toHaveURL(/DEMO-2/);
	await picker(page).getByRole('option', { name: /Ann Lee/ }).click();
	await expect.poll(() => jira.writes.at(-1)).toMatchObject({ path: 'api/2/issue/DEMO-2', body: { fields: { assignee: { accountId: 'ann' } } } });
	await row(page, 'DEMO-2').locator('[data-status]').click();
	await expect(picker(page).getByRole('option', { name: /In Development/ })).toBeVisible();
});

test('a description’s task list shows its boxes; a tick reaches Jira as done', async ({ page }) => {
	const jira = await fakeJira(page);
	const item = (localId: string, state: string, text: string) => ({ type: 'taskItem', attrs: { localId, state }, content: [{ type: 'text', text }] });
	jira.issues.find((i) => i.key === 'DEMO-1')!.fields.description = { type: 'doc', version: 1, content: [{ type: 'taskList', attrs: { localId: 'l1' }, content: [item('a', 'TODO', 'cancel the old pipeline'), item('b', 'DONE', 'keep deploys')] }] } as any;
	const fields = jira.issues[0].fields;
	fields.comment.comments[0].body = fields.description;
	await signIn(page);
	await row(page, 'DEMO-1').click();
	const readOnly = detail(page).locator('article input[type=checkbox]');
	await expect(readOnly.first()).toBeDisabled();
	await expect(readOnly.last()).toBeChecked();
	const boxes = detail(page).locator('.tiptap[contenteditable] input[type="checkbox"]');
	await expect(boxes).toHaveCount(2);
	await expect(boxes.nth(1)).toBeChecked();
	await expect(detail(page).locator('li[data-type="taskItem"] > div').first()).toHaveText('cancel the old pipeline');
	await boxes.first().check();
	await expect
		.poll(() => (jira.writes.findLast((w) => w.body?.fields?.description) as any)?.body.fields.description.content[0].content.map((i: any) => [i.attrs.localId, i.attrs.state]))
		.toEqual([['a', 'DONE'], ['b', 'DONE']]);
	await page.reload();
	await expect(boxes.first()).toBeChecked();
	await expect(readOnly.first()).not.toBeChecked();
	expect(jira.writes).toHaveLength(1);
	jira.refuse = { status: 403, body: { errorMessages: ['Cannot edit this description'] } };
	await boxes.first().uncheck();
	await expect(page.getByRole('alert')).toContainText('Cannot edit this description');
	await expect(boxes.first()).toBeChecked();
});

test('a description’s expand is shut, as in Jira, and opens at its title; an edit inside leaves it open', async ({ page }) => {
	const jira = await fakeJira(page);
	jira.issues.find((i) => i.key === 'DEMO-1')!.fields.description = { type: 'doc', version: 1, content: [{ type: 'expand', attrs: { title: 'Logs' }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'stack trace here' }] }] }] } as any;
	await signIn(page);
	await row(page, 'DEMO-1').click();
	const expand = detail(page).locator('.adf-expand');
	await expect(expand.getByRole('button', { name: 'Logs' })).toBeVisible();
	await expect(expand.getByText('stack trace here')).toBeHidden();
	await expand.getByRole('button', { name: 'Logs' }).click();
	await expect(expand.getByText('stack trace here')).toBeVisible();
	await expand.getByText('stack trace here').click();
	// a click inside an expand has its caret some 30ms later (Chrome, beside the title it keeps out of the text): keys
	// typed sooner go nowhere, which no person is fast enough for
	await expect.poll(() => page.evaluate(() => getSelection()?.type)).toBe('Caret');
	await page.keyboard.type('XYZ');
	await expect(expand.getByText(/XYZ/)).toBeVisible();
});

test('an issue in full: text, properties, activity; Esc goes back', async ({ page }) => {
	await fakeJira(page);
	await signIn(page);
	await row(page, 'DEMO-1').click();
	await expect(page).toHaveURL(/\/mine\/DEMO-1$/);
	await expect(detail(page).locator('textarea').first()).toHaveValue('Login button does nothing');
	await expect(detail(page).locator('.tiptap').first()).toContainText('Steps to reproduce');
	// a custom field, shown with no name known to the app
	await expect(detail(page).locator('dl')).toContainText('Team');
	await expect(detail(page).locator('dl')).toContainText('Lyra');
	// Comments by default; Activity adds the changes
	await expect(detail(page)).toContainText('Looks good to me');
	await expect(detail(page)).not.toContainText('changed Status Backlog → Open');
	await detail(page).getByLabel('Show').selectOption('activity');
	await expect(detail(page)).toContainText('Looks good to me');
	await expect(detail(page)).toContainText('changed Status Backlog → Open');
	// Esc is Back: to the list it was opened from (`/` after sign-in), not a new entry
	await page.keyboard.press('Escape');
	await expect(page).toHaveURL(/\/$/);
	await expect(row(page, 'DEMO-1')).toBeVisible();
});

test('Back walks views and issues, never to the sign-in page', async ({ page }) => {
	await fakeJira(page);
	await signIn(page);
	await row(page, 'DEMO-1').click();
	await expect(page).toHaveURL(/\/mine\/DEMO-1$/);
	// J/K step in place: Back leaves the issue, not the one before it
	await page.keyboard.press('j');
	await expect(page).not.toHaveURL(/\/DEMO-1$/);
	await page.goBack();
	await expect(page).toHaveURL(/\/$/);
	await page.getByText('Reported by me').click();
	await expect(page).toHaveURL(/\/reported$/);
	await page.goBack();
	await expect(page).toHaveURL(/\/$/);
	await page.goBack();
	await expect(page).not.toHaveURL(/\/login$/);
});

test('a tooltip: a status icon names its status, a cut-short title shows in full', async ({ page }) => {
	await fakeJira(page);
	await signIn(page);
	await row(page, 'DEMO-1').locator('[data-status] svg').hover();
	await expect(page.getByRole('tooltip')).toHaveText('Open');
	const title = row(page, 'DEMO-1').locator('span.flex-auto');
	await title.evaluate((el) => (el.style.maxWidth = '100px'));
	await title.hover();
	await expect(page.getByRole('tooltip')).toHaveText('Login button does nothing');
});

test('an image opens in a viewer: arrows step through the issue’s images, Esc closes it and stays on the issue', async ({ page }) => {
	await fakeJira(page);
	await signIn(page);
	await row(page, 'DEMO-2').click();
	await detail(page).locator('a[data-image="before.png"]').click();
	const viewer = page.locator('dialog[open]');
	await expect(viewer).toContainText('before.png');
	await expect(viewer).toContainText('1 / 2');
	await page.keyboard.press('ArrowRight');
	await expect(viewer).toContainText('after.png');
	await page.keyboard.press('Escape');
	await expect(viewer).toHaveCount(0);
	await expect(page).toHaveURL(/\/mine\/DEMO-2$/);
});

test('a click zooms an image to its own size, the point clicked staying under the pointer, and it stays shown', async ({ page }) => {
	await fakeJira(page);
	const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="4000" height="3000"><rect width="4000" height="3000" fill="#ddd"/></svg>';
	await page.route(/attachment/, (r) => (r.request().resourceType() === 'image' ? r.fulfill({ contentType: 'image/svg+xml', body: svg }) : r.fallback()));
	await signIn(page);
	await row(page, 'DEMO-2').click();
	await detail(page).locator('a[data-image="before.png"]').click();
	const img = page.locator('dialog[open] img').first();
	await expect(img).toHaveCSS('opacity', '1');
	await page.waitForTimeout(400);
	const r = (await img.boundingBox())!;
	const [x, y] = [r.x + r.width * 0.75, r.y + r.height * 0.25];
	await page.mouse.click(x, y);
	await expect(img).toHaveCSS('opacity', '1');
	const z = (await img.boundingBox())!;
	expect(z.width).toBe(4000);
	expect(Math.abs((x - z.x) / z.width - 0.75)).toBeLessThan(0.01);
	expect(Math.abs((y - z.y) / z.height - 0.25)).toBeLessThan(0.01);
});

test('J/K and Enter in the list, J on an issue; Space looks', async ({ page }) => {
	await fakeJira(page);
	await signIn(page);
	await row(page, 'DEMO-1').waitFor();
	await page.keyboard.press('j');
	await page.keyboard.press('j');
	await page.keyboard.press(' ');
	await expect(detail(page)).toContainText('DEMO-2');
	await expect(page).not.toHaveURL(/DEMO/); // a look, not an opening
	await page.keyboard.press(' ');
	await page.keyboard.press('Enter');
	await expect(page).toHaveURL(/\/mine\/DEMO-2$/);
	await page.keyboard.press('j');
	await expect(page).toHaveURL(/\/mine\/DEMO-3$/);
	await page.keyboard.press('k');
	await expect(page).toHaveURL(/\/mine\/DEMO-2$/);
});

test('⌘K finds an issue by its text and opens it', async ({ page }) => {
	await fakeJira(page);
	await signIn(page);
	await row(page, 'DEMO-1').waitFor();
	await page.keyboard.press('Control+k');
	await page.getByRole('textbox', { name: 'Quick find' }).fill('dark theme');
	await page.getByRole('option', { name: /Dark theme flickers/ }).click();
	await expect(page).toHaveURL(/\/mine\/DEMO-3$/);
});

test('status: S moves the issue; Jira’s refusal puts it back and says why', async ({ page }) => {
	const jira = await fakeJira(page);
	await signIn(page);
	await row(page, 'DEMO-1').click();
	const status = detail(page).locator('[data-status-button]');
	await expect(status).toContainText('Open');

	await page.keyboard.press('s');
	await picker(page).getByRole('option', { name: /In Development/ }).click();
	await expect(status).toContainText('In Development');
	await expect.poll(() => jira.writes.map((w) => `${w.method} ${w.path}`)).toEqual(['POST api/2/issue/DEMO-1/transitions']);

	jira.refuse = { status: 400, body: { errorMessages: ['Needs a resolution'] } };
	await status.click();
	await picker(page).getByRole('option', { name: /Done/ }).click();
	await expect(page.getByRole('alert')).toContainText('Needs a resolution');
	await expect(status).toContainText('In Development');
});

test('a status Jira wants a resolution for: asked in a form, then the issue moves', async ({ page }) => {
	const jira = await fakeJira(page);
	jira.resolve = true;
	await signIn(page);
	await row(page, 'DEMO-1').click();
	const status = detail(page).locator('[data-status-button]');
	await expect(status).toContainText('Open');
	await page.keyboard.press('s');
	await picker(page).getByRole('option', { name: /Done/ }).click();
	const form = page.getByRole('dialog', { name: 'Move DEMO-1 to Done' });
	await form.getByLabel('Resolution').selectOption({ label: 'Won’t Do' });
	await form.getByRole('button', { name: 'Move' }).click();
	await expect(form).toBeHidden();
	await expect(status).toContainText('Done');
	expect(jira.writes.at(-1)).toMatchObject({ path: 'api/2/issue/DEMO-1/transitions', body: { transition: { id: '3' }, fields: { resolution: { id: '2' } } } });

	// giving up: the issue stays where it was
	await page.keyboard.press('s');
	await picker(page).getByRole('option', { name: /Open/ }).click();
	await expect(status).toContainText('Open');
	await page.keyboard.press('s');
	await picker(page).getByRole('option', { name: /Done/ }).click();
	await form.getByRole('button', { name: 'Cancel' }).click();
	await expect(form).toBeHidden();
	await expect(status).toContainText('Open');
});

test('releases: one row in the sidebar opens the page of the project’s versions; one opens as all its issues', async ({ page }) => {
	await fakeJira(page);
	await signIn(page);
	await page.getByRole('button', { name: 'Releases' }).click();
	await expect(page.getByRole('heading', { name: 'Releases', exact: true })).toBeVisible();
	// the one to come with its dates and how much of it is done, then the one already out
	const release = page.locator('main').getByRole('button', { name: /^2\.0/ });
	await expect(release).toContainText('Dec 1 → Dec 20');
	await expect(release).toContainText('0/2');
	await expect(page.locator('main').getByRole('button', { name: /^1\.9/ })).toContainText('Nov 20');

	await release.click();
	await expect(page.getByRole('heading', { name: '2.0' })).toBeVisible();
	// everyone's issues, not only mine
	await expect(page.locator('main [data-key]')).toHaveCount(2);
	await expect(row(page, 'DEMO-3')).toBeVisible();
	await expect(page.locator('[data-release]')).toHaveText('DEMO · Dec 1 → Dec 20 · 0 of 2 done');
	// and back up to the page
	await page.locator('main').getByRole('button', { name: 'Releases' }).click();
	await expect(page.locator('main').getByRole('button', { name: /^2\.0/ })).toBeVisible();
});

test('right click on a row: its actions, status among them', async ({ page }) => {
	const jira = await fakeJira(page);
	await signIn(page);
	await row(page, 'DEMO-1').click({ button: 'right' });
	await picker(page).getByRole('option', { name: 'Change status…' }).click();
	await picker(page).getByRole('option', { name: /In Development/ }).click();
	await expect(row(page, 'DEMO-1').getByRole('img', { name: 'In Development' })).toBeVisible();
	await expect.poll(() => jira.writes.map((w) => `${w.method} ${w.path}`)).toEqual(['POST api/2/issue/DEMO-1/transitions']);

	await row(page, 'DEMO-1').click({ button: 'right' });
	await page.keyboard.press('Escape');
	await expect(picker(page)).toHaveCount(0);
});

test('properties: A assigns; the read-only proxy’s 403 puts the value back with its message', async ({ page }) => {
	const jira = await fakeJira(page);
	await signIn(page);
	await row(page, 'DEMO-1').click();
	const assignee = detail(page).locator('[data-edit="assignee"]');
	await expect(assignee).toContainText('Egor Tester');

	await page.keyboard.press('a');
	await picker(page).getByRole('option', { name: /Ann Lee/ }).click();
	await expect(assignee).toContainText('Ann Lee');
	await expect.poll(() => jira.writes.at(-1)?.body).toEqual({ fields: { assignee: { accountId: 'ann' } } });

	// a field the app knows only by its schema
	await detail(page).locator('[data-edit="customfield_1"]').click();
	await picker(page).getByRole('option', { name: /Orion/ }).click();
	await expect(detail(page).locator('[data-edit="customfield_1"]')).toHaveText('Orion');
	await expect.poll(() => jira.writes.at(-1)?.body).toEqual({ fields: { customfield_1: { id: '11' } } });

	jira.refuse = { status: 403, body: { error: 'Read-only (JIRO_READONLY): nothing was sent to Jira' } };
	await page.keyboard.press('p');
	await picker(page).getByRole('option', { name: /High/ }).click();
	await expect(page.getByRole('alert')).toContainText('Read-only (JIRO_READONLY)');
	await expect(detail(page).locator('[data-edit="priority"]')).toHaveText('Normal');
});

test('a comment shows at once and reaches Jira as ADF', async ({ page }) => {
	const jira = await fakeJira(page);
	await signIn(page);
	await row(page, 'DEMO-2').click();
	const composer = detail(page).locator('form .tiptap');
	await composer.click();
	await page.keyboard.type('Fixed in the next build');
	await detail(page).getByRole('button', { name: 'Comment' }).click();
	await expect(detail(page).locator('article')).toContainText('Fixed in the next build');
	await expect.poll(() => jira.writes.at(-1)).toMatchObject({
		path: 'api/3/issue/DEMO-2/comment',
		body: { body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Fixed in the next build' }] }] } }
	});
});

test('a long comment folds; Show more unfolds it, a short one has no button', async ({ page }) => {
	const jira = await fakeJira(page);
	const long = Array.from({ length: 30 }, (_, n) => ({ type: 'paragraph', content: [{ type: 'text', text: `Line ${n + 1}` }] }));
	jira.issues.find((i) => i.key === 'DEMO-1')!.fields.comment.comments.push({ id: 'c2', author: { accountId: 'ann', displayName: 'Ann Lee' }, body: { type: 'doc', version: 1, content: long } as never, created: '2026-12-01T10:00:00.000+0000' });
	await signIn(page);
	await row(page, 'DEMO-1').click();
	const article = detail(page).locator('article', { hasText: 'Line 30' });
	await expect(detail(page).locator('article', { hasText: 'Looks good to me' }).getByRole('button', { name: 'Show more' })).toHaveCount(0);
	const fold = article.locator('.tiptap').locator('..');
	expect((await fold.boundingBox())!.height).toBeLessThan(250);
	await article.getByRole('button', { name: 'Show more' }).click();
	expect((await fold.boundingBox())!.height).toBeGreaterThan(400);
	await expect(article.getByRole('button', { name: 'Show less' })).toBeVisible();
});

test('my comment edits in place and deletes', async ({ page }) => {
	const jira = await fakeJira(page);
	await signIn(page);
	await row(page, 'DEMO-2').click();
	await detail(page).locator('form .tiptap').click();
	await page.keyboard.type('Fixed in the nxt build');
	await detail(page).getByRole('button', { name: 'Comment', exact: true }).click();
	const mine = detail(page).locator('article', { hasText: 'Fixed in the nxt build' });
	await expect(mine).not.toHaveClass(/opacity-60/);

	await mine.hover();
	await mine.getByRole('button', { name: 'Edit comment' }).click();
	await mine.locator('.tiptap').click();
	await page.keyboard.press('End');
	await page.keyboard.type('!');
	await mine.getByRole('button', { name: 'Save' }).click();
	await expect(detail(page).locator('article', { hasText: 'Fixed in the nxt build!' })).toBeVisible();
	await expect.poll(() => jira.writes.at(-1)).toMatchObject({ method: 'PUT', path: expect.stringMatching(/^api\/3\/issue\/DEMO-2\/comment\/c\d+$/) });

	page.once('dialog', (d) => d.accept());
	const edited = detail(page).locator('article', { hasText: 'Fixed in the nxt build!' });
	await edited.hover();
	await edited.getByRole('button', { name: 'Delete comment' }).click();
	await expect(edited).toHaveCount(0);
	await expect.poll(() => jira.writes.at(-1)?.method).toBe('DELETE');
	await expect(detail(page).locator('article')).toHaveCount(0);
});

test('C creates an issue and opens it', async ({ page }) => {
	const jira = await fakeJira(page);
	await signIn(page);
	await row(page, 'DEMO-1').waitFor();
	await page.keyboard.press('c');
	const form = page.getByRole('dialog', { name: 'New issue' });
	await expect(form.getByRole('button', { name: 'Type, Task' })).toBeVisible();
	await form.getByLabel('Title').fill('Typo on the pricing page');
	await form.locator('.tiptap').click();
	await page.keyboard.type('The word is “recieve”');
	await form.getByRole('button', { name: 'Create issue' }).click();
	await expect(page).toHaveURL(/\/mine\/DEMO-6$/);
	await expect(detail(page).locator('textarea').first()).toHaveValue('Typo on the pricing page');
	expect(jira.writes.at(-1)).toMatchObject({ method: 'POST', path: 'api/3/issue', body: { fields: { project: { key: 'DEMO' }, issuetype: { id: '100' }, summary: 'Typo on the pricing page' } } });
});

test('+ on a board column creates the issue in that column', async ({ page }) => {
	const jira = await fakeJira(page);
	await signIn(page);
	await row(page, 'DEMO-1').waitFor();
	await page.keyboard.press('g');
	await page.keyboard.press('b');
	await page.getByRole('button', { name: 'New issue in In Development' }).click();
	const form = page.getByRole('dialog', { name: 'New issue' });
	await expect(form).toContainText('New issue in In Development');
	await form.getByLabel('Title').fill('Flaky login test');
	await form.getByRole('button', { name: 'Create issue' }).click();
	await expect(page).toHaveURL(/\/mine\/DEMO-6$/);
	// Jira creates it in the first status; a transition takes it to the column
	await expect.poll(() => jira.writes.at(-1)).toMatchObject({ method: 'POST', path: 'api/2/issue/DEMO-6/transitions' });
});

test('a field pinned from More stays shown, on other issues too', async ({ page }) => {
	await fakeJira(page);
	await signIn(page);
	await row(page, 'DEMO-2').click();
	const props = detail(page).locator('dl');
	await props.getByRole('button', { name: /More fields/ }).click();
	await props.getByRole('button', { name: 'Pin MR' }).click();
	await props.getByRole('button', { name: 'Less' }).click();
	await expect(props.getByRole('button', { name: 'Unpin MR' })).toBeAttached();
	await page.keyboard.press('j');
	await expect(page).toHaveURL(/DEMO-3$/);
	await expect(props.getByRole('button', { name: 'Unpin MR' })).toBeAttached();
});

test('the copy button beside the key copies the issue’s Jira link', async ({ page, context }) => {
	await context.grantPermissions(['clipboard-read', 'clipboard-write']);
	await fakeJira(page);
	await signIn(page);
	await row(page, 'DEMO-1').click();
	await detail(page).getByText('DEMO-1', { exact: true }).hover();
	await detail(page).getByRole('button', { name: 'Copy link to DEMO-1' }).click();
	await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('https://demo.atlassian.net/browse/DEMO-1');
});

test('a field pinned in Jira shows without pinning it here', async ({ page }) => {
	const jira = await fakeJira(page);
	jira.pinned.DEMO = ['customfield_2'];
	await signIn(page);
	await row(page, 'DEMO-2').click();
	const props = detail(page).locator('dl');
	await expect(props.getByLabel('Pinned in Jira')).toBeAttached();
	await expect(props).toContainText('MR');
	await expect(props.getByRole('button', { name: /More fields/ })).toContainText('1'); // Team alone
});

test('the cache: reloaded with no Jira, the list, the issue and what is editable are there', async ({ page }) => {
	const jira = await fakeJira(page);
	await signIn(page);
	await row(page, 'DEMO-1').click();
	await detail(page).locator('[data-edit="priority"]').waitFor();

	jira.offline = true;
	await page.reload();
	await expect(detail(page)).toContainText('Login button does nothing');
	await page.keyboard.press('p');
	await expect(picker(page).getByRole('option', { name: /High/ })).toBeVisible();
	await page.keyboard.press('Escape');
	await page.keyboard.press('Escape');
	await expect(row(page, 'DEMO-2')).toBeVisible();
	// no Jira: a sync makes the dot by the workspace red and say so
	await page.getByRole('button', { name: 'Sync' }).click();
	const workspace = page.locator('[popovertarget="workspace"]');
	await expect(workspace.locator('[data-status].bg-danger')).toBeVisible();
	await page.mouse.move(0, 0);
	await workspace.hover();
	await expect(page.getByRole('tooltip')).toHaveText(/^Offline, showing the cache/);
});

test('offline: a change waits, shown as unsent, and goes when Jira is back', async ({ page }) => {
	const jira = await fakeJira(page);
	await signIn(page);
	await row(page, 'DEMO-1').click();
	// editable once Jira's edit screen is known
	await detail(page).locator('[data-edit="priority"]').waitFor();
	jira.offline = true;
	await page.keyboard.press('p');
	await picker(page).getByRole('option', { name: /High/ }).click();
	await expect(detail(page).locator('[data-edit="priority"]')).toHaveText('High');
	await page.keyboard.press('Escape');
	const unsent = page.getByRole('button', { name: '1 unsent' });
	await expect(unsent).toBeVisible();
	expect(jira.writes).toEqual([]);

	jira.offline = false;
	await unsent.click();
	await expect(unsent).toHaveCount(0);
	expect(jira.writes.at(-1)?.body).toEqual({ fields: { priority: { id: '1' } } });
	await page.reload();
	await expect(row(page, 'DEMO-1')).toBeVisible();
});

test('several sites: each its own issues; the workspace menu switches; signing out of one shows the other', async ({ page }) => {
	await fakeJira(page);
	await signIn(page);
	await row(page, 'DEMO-1').waitFor();
	await signIn(page, 'https://other.atlassian.net');
	const workspace = page.locator('[popovertarget="workspace"]');
	await expect(workspace).toContainText('other');
	await expect(page.getByText('No issues')).toBeVisible();
	await expect(row(page, 'DEMO-1')).toHaveCount(0);

	await workspace.click();
	await page.locator('#workspace').getByRole('button', { name: 'demo', exact: true }).click();
	await expect(workspace).toContainText('demo');
	await expect(row(page, 'DEMO-1')).toBeVisible();

	await workspace.click();
	await page.getByRole('button', { name: 'Sign out of demo' }).click();
	await expect(workspace).toContainText('other');
	await workspace.click();
	await expect(page.locator('#workspace').getByRole('button', { name: 'demo', exact: true })).toHaveCount(0);
});

test('the sidebar drags wider, no narrower than its least, is kept on reload and in another tab; a double click resets it', async ({ page }) => {
	await fakeJira(page);
	await signIn(page);
	const edge = page.getByRole('separator', { name: 'Resize sidebar' });
	const other = await page.context().newPage();
	await fakeJira(other);
	await other.goto('/');
	const otherEdge = other.getByRole('separator', { name: 'Resize sidebar' });
	await expect(otherEdge).toHaveAttribute('aria-valuenow', '14');
	const drag = async (by: number) => {
		const b = (await edge.boundingBox())!;
		await page.mouse.move(b.x + b.width / 2, b.y + 200);
		await page.mouse.down();
		await page.mouse.move(b.x + b.width / 2 + by, b.y + 200, { steps: 5 });
		await page.mouse.up();
	};
	await expect(edge).toHaveAttribute('aria-valuenow', '14');
	await expect(edge).toHaveCSS('cursor', 'col-resize');
	await drag(60);
	await expect(edge).toHaveAttribute('aria-valuenow', '17.75');
	await expect(otherEdge).toHaveAttribute('aria-valuenow', '17.75');
	await page.reload();
	await expect(edge).toHaveAttribute('aria-valuenow', '17.75');
	await drag(-300);
	await expect(edge).toHaveAttribute('aria-valuenow', '11.25');
	// at its least it can only grow: the cursor says so
	await expect(edge).toHaveCSS('cursor', 'e-resize');
	await edge.dblclick();
	await expect(edge).toHaveAttribute('aria-valuenow', '14');
});

test('Search saves a named favorite and removing its star preserves the Jira filter', async ({ page }) => {
	const jira = await fakeJira(page);
	await signIn(page);
	await page.getByRole('button', { name: 'Search', exact: true }).click();
	const box = page.getByRole('searchbox', { name: 'Search Jira' });
	await box.fill('export');
	await box.press('Enter');
	await expect(row(page, 'DEMO-2')).toBeVisible();
	await expect(row(page, 'DEMO-1')).toHaveCount(0);

	await page.getByRole('button', { name: 'Save search to Favorites' }).click();
	await page.getByRole('textbox', { name: 'View name' }).fill('Exports');
	await page.keyboard.press('Enter');
	await expect(page.getByRole('heading', { name: 'Exports' })).toBeVisible();
	await expect(row(page, 'DEMO-2')).toBeVisible();
	const entry = page.getByRole('region', { name: 'Favorites' }).getByRole('button', { name: 'Exports' });
	await expect(entry).toBeVisible();
	expect(jira.filters).toEqual([{ id: '500', name: 'Exports', jql: 'text ~ "export*" ORDER BY updated DESC' }]);
	await page.locator('main header').getByRole('button', { name: 'Remove from Favorites' }).click();
	await expect(entry).toHaveCount(0);
	expect(jira.favoriteFilters.size).toBe(0);
	expect(jira.filters).toHaveLength(1);
	await expect(page.getByRole('region', { name: 'Views', exact: true }).getByRole('button', { name: 'Exports' })).toBeVisible();
});

test('Search’s fields make JQL, as Jira’s basic search does', async ({ page }) => {
	await fakeJira(page);
	await signIn(page);
	await page.getByRole('button', { name: 'Search', exact: true }).click();
	await page.getByRole('button', { name: 'Status', exact: true }).click();
	await page.getByRole('option', { name: 'In Development' }).click();
	await page.keyboard.press('Escape');
	await expect(row(page, 'DEMO-3')).toBeVisible();
	await expect(row(page, 'DEMO-1')).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Status', exact: true })).toContainText('Status: In Development');
	// open again: what is chosen comes first
	await page.getByRole('button', { name: 'Status', exact: true }).click();
	await expect(page.getByRole('option').first()).toContainText('In Development');
	await page.keyboard.press('Escape');
	// the field wrote its JQL into the text, and reads the text back: edited by hand, the button follows
	const text = page.getByRole('searchbox', { name: 'Search Jira' });
	await page.getByRole('button', { name: 'Show JQL' }).click();
	await expect(text).toHaveValue('status in ("In Development")');
	await text.fill('status in ("Open")');
	await text.press('Enter');
	await expect(page.getByRole('button', { name: 'Status', exact: true })).toContainText('Status: Open');
	await page.getByRole('button', { name: 'Clear' }).click();
	await expect(text).toHaveValue('');
});

test('Search’s fields offer the site’s projects offline too, as they were last fetched', async ({ page }) => {
	const jira = await fakeJira(page);
	await signIn(page);
	await page.getByRole('button', { name: 'Search', exact: true }).click();
	await page.getByRole('button', { name: 'Space', exact: true }).click();
	await expect(page.getByRole('option', { name: /Operations/ })).toBeVisible();
	jira.offline = true;
	await page.reload();
	await page.getByRole('button', { name: 'Space', exact: true }).click();
	await expect(page.getByRole('option', { name: /Operations/ })).toBeVisible();
});

test('Search’s fields show what each value is: a type’s icon, a status, a person', async ({ page }) => {
	await fakeJira(page);
	await signIn(page);
	await page.getByRole('button', { name: 'Search', exact: true }).click();
	await page.getByRole('button', { name: 'Type', exact: true }).click();
	await expect(page.getByRole('option', { name: 'Bug' }).locator('img')).toHaveAttribute('src', /^data:image\/svg/);
	await page.keyboard.press('Escape');
	await page.getByRole('button', { name: 'Assignee', exact: true }).click();
	await expect(page.getByRole('option', { name: /Ann Lee/ })).toContainText('AL');
});

test('a saved view exposes its query on demand, reverts drafts and saves changes in Jira', async ({ page }) => {
	const jira = await fakeJira(page);
	jira.filters = [{ id: '7', name: 'Everything', jql: 'project = DEMO' }];
	await signIn(page);
	await page.locator('nav').getByRole('button', { name: 'Everything' }).click();
	const text = page.getByRole('searchbox', { name: 'View query' });
	await expect(text).toBeHidden();
	await page.getByRole('button', { name: 'Edit view query' }).click();
	await expect(text).toHaveValue('project = DEMO');
	await row(page, 'DEMO-1').waitFor();
	await page.getByRole('button', { name: 'Status', exact: true }).click();
	await page.getByRole('option', { name: 'In Development' }).click();
	await page.keyboard.press('Escape');
	await expect(text).toHaveValue('project = DEMO AND status in ("In Development")');
	await expect(row(page, 'DEMO-4')).toBeVisible();
	await expect(row(page, 'DEMO-1')).toHaveCount(0);
	// put back: the filter as Jira has it
	await page.getByRole('button', { name: 'Revert' }).click();
	await expect(text).toHaveValue('project = DEMO');
	await expect(row(page, 'DEMO-1')).toBeVisible();
	// typed, then saved
	await text.fill('project = DEMO AND status in ("In Development")');
	await text.press('Enter');
	await expect(row(page, 'DEMO-1')).toHaveCount(0);
	await page.getByRole('button', { name: 'Save', exact: true }).click();
	await expect.poll(() => jira.filters[0].jql).toBe('project = DEMO AND status in ("In Development")');
	await expect(page.getByRole('button', { name: 'Revert' })).toHaveCount(0);
	await expect(row(page, 'DEMO-4')).toBeVisible();
});

test('a multiline view query fits on one line and Status keeps missing values alongside current categories', async ({ page }) => {
	const jira = await fakeJira(page);
	jira.filters = [{ id: '7', name: 'Lines', jql: 'project = DEMO\nAND status IN (Ghost)' }];
	// the site's statuses, done first (later routes come first)
	const cat = (name: string, key: string) => ({ name, statusCategory: { key } });
	await page.route(/\/api\/2\/(project|issuetype|status)$/, (route) =>
		route.fulfill({ json: route.request().url().endsWith('status') ? [cat('Done', 'done'), cat('In Development', 'indeterminate'), cat('Open', 'new')] : [] })
	);
	await signIn(page);
	await page.locator('nav').getByRole('button', { name: 'Lines' }).click();
	await page.getByRole('button', { name: 'Edit view query' }).click();
	await expect(page.getByRole('searchbox', { name: 'View query' })).toHaveValue('project = DEMO AND status IN (Ghost)');
	await expect(page.getByRole('button', { name: 'Revert' })).toHaveCount(0);
	await page.getByRole('button', { name: 'Status', exact: true }).click();
	await expect(page.getByRole('option')).toHaveText([/Ghost/, /Open/, /In Development/, /Done/]);
});

test('New view opens an empty Search', async ({ page }) => {
	await fakeJira(page);
	await signIn(page);
	await page.getByRole('button', { name: 'Search', exact: true }).click();
	await page.getByRole('searchbox', { name: 'Search Jira' }).fill('export');
	await page.keyboard.press('Enter');
	await row(page, 'DEMO-2').waitFor();
	await page.locator('nav').getByRole('button', { name: 'New view' }).click();
	await expect(page.getByRole('searchbox', { name: 'Search Jira' })).toHaveValue('');
	await expect(row(page, 'DEMO-2')).toHaveCount(0);
});

test('an MR’s pipeline: connect GitLab once, then the issue and its row show it', async ({ page }) => {
	await fakeJira(page);
	await signIn(page);
	await row(page, 'DEMO-1').click();
	await detail(page).getByRole('button', { name: 'Show pipeline: connect GitLab', exact: true }).click();
	await detail(page).getByLabel('GitLab token').fill('glpat-x');
	await detail(page).getByRole('button', { name: 'Save', exact: true }).click();
	await expect(detail(page).locator('[data-pipeline="failed"]')).toContainText('failed');
	// the property shows the MR's number, not its title: that is in the card on hover
	await expect(detail(page).getByRole('link', { name: '!7', exact: true })).toBeVisible();
	await expect(detail(page)).not.toContainText('Fix login');
	await detail(page).getByRole('link', { name: '!7', exact: true }).hover();
	await expect(page.getByRole('tooltip')).toContainText('Fix login');
	await page.mouse.move(0, 0);
	await page.keyboard.press('Escape');
	await expect(row(page, 'DEMO-1').locator('[data-pipeline="failed"]')).toBeVisible();
	// as Linear's pull requests: a chip with the MR's number, and on hover a card with its title and failed job
	await row(page, 'DEMO-1').locator('[data-mr]').hover();
	await expect(page.getByRole('tooltip')).toContainText('Fix login');
	await expect(page.getByRole('tooltip')).toContainText('acme/app!1');
	await expect(page.getByRole('tooltip')).toContainText('unit tests');
});

/** Ann comments on the issue now, as Jira would have it: `text`, or a mention of me first. */
function annComments(jira: Awaited<ReturnType<typeof fakeJira>>, key: string, text: string, mention = false) {
	const i = jira.issues.find((x) => x.key === key)!;
	const now = new Date().toISOString();
	const content = [...(mention ? [{ type: 'mention', attrs: { id: 'me', text: '@Egor Tester' } }] : []), { type: 'text', text }];
	i.fields.comment.comments.push({ id: `c${Date.now()}`, author: { accountId: 'ann', displayName: 'Ann Lee' }, body: { type: 'doc', version: 1, content: [{ type: 'paragraph', content }] } as never, created: now });
	i.fields.updated = now;
}

test('an MR’s running pipeline is asked again till it ends; a failure shows its job and is a line in Inbox', async ({ page }) => {
	const jira = await fakeJira(page);
	jira.pipeline = 'running';
	await page.clock.install();
	await signIn(page);
	await row(page, 'DEMO-1').click();
	await detail(page).getByRole('button', { name: 'Show pipeline: connect GitLab', exact: true }).click();
	await detail(page).getByLabel('GitLab token').fill('glpat-x');
	await detail(page).getByRole('button', { name: 'Save', exact: true }).click();
	await expect(detail(page).locator('[data-pipeline="running"]')).toBeVisible();
	jira.pipeline = 'failed';
	await page.clock.fastForward(31_000);
	await expect(detail(page).locator('[data-pipeline="failed"]')).toBeVisible();
	await expect(detail(page).getByRole('link', { name: 'unit tests' })).toHaveAttribute('href', /jobs\/9$/);
	await page.locator('nav').getByRole('button', { name: 'Inbox' }).click();
	await expect(page.locator('#inbox [data-key="DEMO-1"]')).toContainText('Pipeline failed: unit tests');
});

test('rows show the pipelines of MRs in a field an opened issue had one in, without being opened', async ({ page }) => {
	const jira = await fakeJira(page);
	jira.gitlab = true;
	await signIn(page);
	await row(page, 'DEMO-1').click();
	await expect(detail(page).locator('[data-pipeline="failed"]')).toBeVisible();
	await page.keyboard.press('Escape');
	await page.getByRole('button', { name: 'Sync', exact: true }).click();
	await expect(row(page, 'DEMO-3').locator('[data-pipeline="failed"]')).toBeVisible();
});

test('Inbox: what came before its first run is read, what others do after is unread until the issue is opened', async ({ page }) => {
	// the fake's events are of early December, and Inbox shows two weeks: its clock stays there
	await page.clock.setFixedTime(new Date('2026-12-05T12:00:00Z'));
	const jira = await fakeJira(page);
	await signIn(page);
	const bell = page.locator('nav').getByRole('button', { name: 'Inbox' });
	await bell.click();
	const old = page.locator('#inbox [data-key="DEMO-1"]');
	await expect(old).toContainText(/Ann Lee commented:\s+Looks good to me/);
	await expect(page.locator('#inbox [data-key="DEMO-3"]')).toContainText(/Ann Lee moved it\s+Backlog → Open/);
	await expect(page.locator('#inbox').getByRole('button', { name: /^Mark .* read$/ })).toHaveCount(0);
	await page.keyboard.press('Escape');
	await expect(page.locator('#inbox')).toHaveCount(0);

	annComments(jira, 'DEMO-2', 'Ship it');
	await bell.click();
	const line = page.locator('#inbox [data-key="DEMO-2"]');
	await expect(line).toContainText(/Ann Lee commented:\s+Ship it/);
	await expect(page.locator('#inbox').getByRole('button', { name: 'Mark DEMO-2 read' })).toBeVisible();
	await line.click();
	await expect(page.locator('#inbox')).toBeHidden();
	await expect(detail(page)).toContainText('Export report as CSV');
	await bell.click();
	await expect(page.locator('#inbox').getByRole('button', { name: 'Mark DEMO-2 read' })).toHaveCount(0);
});

test('a mention while the tab is in the background is a system notification', async ({ page }) => {
	await page.addInitScript(() => {
		Object.defineProperty(document, 'hidden', { get: () => true });
		const w = window as unknown as { notes: string[]; Notification: unknown };
		w.notes = [];
		w.Notification = class {
			static permission = 'granted';
			onclick = null;
			constructor(title: string, o: NotificationOptions) {
				w.notes.push(`${title} | ${o.body}`);
			}
			close() {}
		};
	});
	const jira = await fakeJira(page);
	await signIn(page);
	annComments(jira, 'DEMO-2', 'Ship it');
	annComments(jira, 'DEMO-4', 'can you look?', true);
	await page.locator('nav').getByRole('button', { name: 'Inbox' }).click();
	await expect(page.locator('#inbox [data-key="DEMO-4"]')).toBeVisible();
	await expect.poll(() => page.evaluate(() => (window as unknown as { notes: string[] }).notes)).toEqual(['DEMO-4 Upgrade the build | Ann Lee: @Egor Tester can you look?']);
});

test('@ in a comment: the people the cache knows at once, while Jira’s search is still out', async ({ page }) => {
	await fakeJira(page);
	// Jira's user search never answers
	await page.route('**/user/search**', () => {});
	await signIn(page);
	await row(page, 'DEMO-2').click();
	const composer = detail(page).locator('form .tiptap');
	await composer.click();
	await page.keyboard.type('@An');
	await expect(page.getByRole('option', { name: /Ann Lee/ })).toBeVisible({ timeout: 1000 });
	await page.keyboard.type('nx');
	await expect(page.getByRole('option', { name: /Ann Lee/ })).toHaveCount(0);
});

test('a popup that doesn’t fit under its anchor opens above it (CSS anchor positioning)', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 400 });
	const jira = await fakeJira(page);
	// The formatting toolbar leaves space below a short menu. Use enough people to exercise the flip.
	jira.issues.forEach((issue, i) => { issue.fields.reporter = { accountId: 'p' + i, displayName: 'Person ' + i }; });
	await signIn(page);
	await row(page, 'DEMO-2').click();
	const composer = detail(page).locator('form .tiptap');
	await composer.evaluate((el) => el.scrollIntoView({ block: 'end' }));
	await composer.click();
	await page.keyboard.type('@');
	const menu = page.getByRole('listbox').filter({ has: page.getByRole('option', { name: /Ann Lee/ }) });
	await expect(menu).toBeVisible();
	const box = (await menu.boundingBox())!;
	const line = (await composer.locator('p').first().boundingBox())!;
	// no room under the line typed in, so above it, all of it on screen
	expect(line.y + line.height + box.height).toBeGreaterThan(400);
	expect(box.y).toBeGreaterThanOrEqual(0);
	expect(box.y + box.height).toBeLessThanOrEqual(line.y);
});

test('a phone’s sidebar on a short screen scrolls instead of squeezing its rows', async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 360 });
	await fakeJira(page);
	await signIn(page);
	await row(page, 'DEMO-1').waitFor();
	await page.getByRole('button', { name: 'Menu' }).click();
	const nav = page.locator('nav');
	expect((await nav.getByRole('button', { name: 'Reported by me' }).boundingBox())!.height).toBe(44);
	expect(await nav.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
	// scrolled to the end, the head (workspace, Inbox, Quick find) stays on top
	const head = (await nav.getByRole('button', { name: 'Quick find' }).boundingBox())!.y;
	await nav.evaluate((el) => el.scrollTo(0, el.scrollHeight));
	expect((await nav.getByRole('button', { name: 'Quick find' }).boundingBox())!.y).toBe(head);
});

test.describe('a touch screen', () => {
	// no motion: a sheet still sliding in is no target for a tap (Playwright scrolls to one that moves, which swipes the sheet shut)
	test.use({ viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true, contextOptions: { reducedMotion: 'reduce' } });

	test('W watches from the compact issue header', async ({ page }) => {
		const jira = await fakeJira(page);
		await signIn(page);
		await row(page, 'DEMO-1').tap();
		await expect(detail(page).getByRole('button', { name: 'Watch', exact: true })).toBeVisible();
		await page.keyboard.press('w');
		await expect.poll(() => jira.writes.at(-1)?.path).toMatch(/DEMO-1\/watchers$/);
	});

	test('folding keeps a checklist draft, its focus and the submit button in view', async ({ page }) => {
		const jira = await fakeJira(page);
		await signIn(page);
		const first = row(page, 'DEMO-1');
		await expect(first).toContainText('DEMO-1');
		await first.tap();
		const issue = detail(page);
		const rail = page.getByRole('navigation', { name: 'Issues in this view' });
		await expect(rail).toHaveCount(0);
		await issue.getByRole('button', { name: 'Add a comment…' }).tap();
		const form = issue.locator('form');
		const draft = form.locator('[contenteditable=true]');
		await expect(draft).toBeFocused();
		await form.getByRole('button', { name: 'Checklist' }).tap();
		await page.keyboard.type('Test with Wi-Fi off');
		await expect(draft.getByRole('checkbox')).not.toBeChecked();
		for (const width of [885, 347]) {
			await page.setViewportSize({ width, height: width === 885 ? 669 : 425 });
			await expect(rail).toHaveCount(width === 885 ? 1 : 0);
			await expect(draft).toBeFocused();
			await expect(draft).toContainText('Test with Wi-Fi off');
			await expect(form).toBeInViewport({ ratio: 0.99 });
		}
		await form.getByRole('button', { name: 'Comment', exact: true }).tap();
		await expect.poll(() => jira.writes.at(-1)?.body.body.content[0].type).toBe('taskList');
		const own = issue.locator('article').filter({ hasText: 'Test with Wi-Fi off' });
		await expect(own.getByRole('checkbox')).toBeDisabled();
		await own.getByRole('button', { name: 'Edit comment' }).tap();
		await own.getByRole('checkbox').check();
		await own.getByRole('button', { name: 'Save' }).tap();
		await expect.poll(() => jira.writes.at(-1)?.body.body.content[0].content[0].attrs.state).toBe('DONE');
		await page.reload();
		await expect(own.getByRole('checkbox')).toBeChecked();
		await page.setViewportSize({ width: 885, height: 669 });
		await rail.locator('[data-key="DEMO-2"]').tap();
		await expect(issue.locator('textarea').first()).toHaveValue('Export report as CSV');
		await issue.getByRole('button', { name: 'Back to list' }).tap();
		await expect(first).toBeVisible();
	});

	test('the status picker opens with no keyboard, and a keyboard showing (a shorter window, the document nudged) keeps it', async ({ page }) => {
		const jira = await fakeJira(page);
		await signIn(page);
		await row(page, 'DEMO-1').tap();
		await detail(page).locator('[data-status-button]').tap();
		// a bottom sheet on a phone, with a title: three statuses need no field to type in
		await expect(picker(page).getByRole('heading', { name: 'Move to' })).toBeVisible();
		await expect(picker(page).getByRole('textbox')).toHaveCount(0);
		await page.setViewportSize({ width: 393, height: 500 });
		await page.evaluate(() => document.dispatchEvent(new Event('scroll')));
		await picker(page).getByRole('option', { name: /In Development/ }).tap();
		await expect.poll(() => jira.writes.map((w) => `${w.method} ${w.path}`)).toEqual(['POST api/2/issue/DEMO-1/transitions']);
		// picked: the sheet slides out
		await expect(picker(page)).toHaveCount(0);
	});

	test('a long press opens Select and a second tap extends the selection for bulk changes', async ({ page }) => {
		const jira = await fakeJira(page);
		await signIn(page);
		const box = (await row(page, 'DEMO-2').boundingBox())!;
		const touch = await page.context().newCDPSession(page);
		await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + 150, y: box.y + box.height / 2 }] });
		await expect(picker(page).getByRole('heading', { name: 'DEMO-2' })).toBeVisible();
		await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
		// the finger lifting is no tap: the list is still there, the issue not opened
		await expect(detail(page)).toHaveCount(0);
		// a look beside the list is a wide screen's
		await expect(picker(page).getByRole('option', { name: 'Quick look' })).toHaveCount(0);
		await picker(page).getByRole('option', { name: 'Select', exact: true }).tap();
		await expect(picker(page)).toHaveCount(0);

		// When an issue is selected, tapping another adds it to the selection.
		await row(page, 'DEMO-4').tap({ position: { x: 150, y: 10 } });
		const bar = page.getByRole('toolbar', { name: 'Selected issues' });
		await expect(bar).toContainText('2 selected');
		await bar.getByRole('button', { name: 'Assign to me' }).tap();
		await expect.poll(() => jira.writes.map((w) => `${w.method} ${w.path}`).sort()).toEqual(['PUT api/2/issue/DEMO-2', 'PUT api/2/issue/DEMO-4']);
		await bar.getByRole('button', { name: 'Deselect all' }).tap();
		await row(page, 'DEMO-4').tap({ position: { x: 150, y: 10 } });
		await expect(detail(page)).toContainText('Upgrade the build');
	});

	test('Filter and Display are sheets too: Filter walks its levels in one, Display switches to the board', async ({ page }) => {
		await fakeJira(page);
		await signIn(page);
		await row(page, 'DEMO-1').waitFor();
		await page.getByRole('button', { name: 'Filter', exact: true }).tap();
		await picker(page).getByRole('option', { name: /^Status\s*\d?$/ }).tap();
		await picker(page).getByRole('option', { name: /In Development/ }).tap();
		await expect(page.locator('main [data-key]')).toHaveCount(2);
		await picker(page).getByRole('button', { name: 'Back' }).tap();
		await expect(picker(page).getByRole('option', { name: 'Status · In Development' })).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(picker(page)).toHaveCount(0);

		await page.getByRole('button', { name: 'Display' }).tap();
		const display = page.getByRole('dialog', { name: 'Display' });
		await display.getByRole('button', { name: 'Board' }).tap();
		await expect(page.locator('section[aria-label="In Development"] [data-key]')).toHaveCount(2);
		await page.keyboard.press('Escape');
		await expect(display).toHaveCount(0);
	});
});

test('a phone shows where it goes: an issue slides in and back out, another view fades', async ({ page }) => {
	await page.setViewportSize({ width: 393, height: 852 });
	await fakeJira(page);
	await signIn(page);
	await row(page, 'DEMO-1').waitFor();
	// each move the page announced for its view transition, and its end
	await page.evaluate(() => {
		const w = window as unknown as { moves: string[] };
		w.moves = [];
		new MutationObserver(() => w.moves.push(document.documentElement.dataset.nav ?? 'done')).observe(document.documentElement, { attributeFilter: ['data-nav'] });
	});
	const moves = () => page.evaluate(() => (window as unknown as { moves: string[] }).moves);
	await row(page, 'DEMO-1').click();
	await expect(detail(page)).toContainText('Login button does nothing');
	await expect.poll(moves).toEqual(['push', 'done']);
	await page.getByRole('button', { name: 'Back to list' }).click();
	await expect.poll(moves).toEqual(['push', 'done', 'pop', 'done']);
	await page.getByRole('button', { name: 'Recently updated' }).click();
	await expect(page.getByRole('heading', { name: 'Recently updated' })).toBeVisible();
	await expect.poll(moves).toEqual(['push', 'done', 'pop', 'done', 'fade', 'done']);

	// a wide screen shows both at once: nothing moves
	await page.setViewportSize({ width: 1280, height: 800 });
	await row(page, 'DEMO-1').click();
	await expect(detail(page)).toContainText('Login button does nothing');
	expect(await moves()).toHaveLength(6);
});

test('Inbox: the unread dot marks that line read without opening it; lines sit under their day', async ({ page }) => {
	const jira = await fakeJira(page);
	await signIn(page);
	const bell = page.locator('nav').getByRole('button', { name: 'Inbox' });
	annComments(jira, 'DEMO-2', 'Ship it');
	await bell.click();
	const inbox = page.locator('#inbox');
	await expect(inbox.getByRole('heading', { name: 'Today' })).toBeVisible();
	await inbox.getByRole('button', { name: 'Mark DEMO-2 read' }).click();
	await expect(inbox.getByRole('button', { name: 'Mark DEMO-2 read' })).toHaveCount(0);
	await expect(inbox).toBeVisible();
	await expect(detail(page)).toHaveCount(0);
});

test('New issue from the sidebar', async ({ page }) => {
	await fakeJira(page);
	await signIn(page);
	await page.locator('nav').getByRole('button', { name: 'New issue' }).click();
	await expect(page.getByRole('dialog', { name: 'New issue' })).toBeVisible();
});

test('a row dragged to another group of the list takes its status, or its assignee', async ({ page }) => {
	await fakeJira(page);
	await signIn(page);
	const group = (name: RegExp) => page.locator('main section').filter({ has: page.getByRole('button', { name }) });
	await row(page, 'DEMO-1').dragTo(group(/^In Development/));
	await expect(group(/^In Development/).locator('[data-key="DEMO-1"]')).toBeVisible();
	await expect(page.getByRole('button', { name: /In Development 3/ })).toBeVisible();

	await page.getByRole('button', { name: 'Display' }).click();
	await page.getByLabel('Grouping').selectOption('assignee');
	await page.keyboard.press('Escape');
	await row(page, 'DEMO-3').dragTo(group(/Egor Tester/));
	await expect(group(/Egor Tester/).locator('[data-key="DEMO-3"]')).toBeVisible();
});

test('links: + links an issue from either side, × takes the link away', async ({ page }) => {
	const jira = await fakeJira(page);
	await signIn(page);
	await row(page, 'DEMO-1').click();
	await detail(page).getByRole('button', { name: 'Link an issue' }).click();
	await picker(page).getByRole('option', { name: /DEMO-1 blocks/ }).click();
	await picker(page).getByRole('option', { name: /DEMO-3/ }).click();
	await expect(detail(page).getByRole('heading', { name: 'blocks' })).toBeVisible();
	await expect.poll(() => jira.writes.at(-1)?.body).toEqual({ type: { id: '1' }, inwardIssue: { key: 'DEMO-1' }, outwardIssue: { key: 'DEMO-3' } });
	// fetched again: Jira's id, so it can be removed
	await detail(page).getByRole('button', { name: 'Remove link to DEMO-3' }).click();
	await expect(detail(page).getByRole('heading', { name: 'blocks' })).toHaveCount(0);
	await expect.poll(() => jira.writes.at(-1)?.method).toBe('DELETE');
});

test('time: T logs work; W watches', async ({ page }) => {
	const jira = await fakeJira(page);
	await signIn(page);
	await row(page, 'DEMO-1').click();
	await expect(detail(page).locator('[data-edit="time"]')).toHaveText('Log time');
	await page.keyboard.press('t');
	await detail(page).getByLabel('Log time').fill('1h 30m');
	await page.keyboard.press('Enter');
	await expect(detail(page).locator('[data-edit="time"]')).toContainText('1h 30m logged');
	await expect.poll(() => jira.writes.at(-1)?.body).toEqual({ timeSpentSeconds: 5400 });

	await page.keyboard.press('w');
	await expect(detail(page).getByRole('button', { name: 'Stop watching' })).toBeVisible();
	await expect.poll(() => jira.writes.at(-1)?.path).toMatch(/DEMO-1\/watchers$/);
});

test('⌘-click and ⇧-click select a range for assignment and Esc clears the selection', async ({ page }) => {
	const jira = await fakeJira(page);
	await signIn(page);
	await row(page, 'DEMO-1').click({ modifiers: ['ControlOrMeta'] });
	await row(page, 'DEMO-4').click({ modifiers: ['Shift'] });
	const bar = page.getByRole('toolbar', { name: 'Selected issues' });
	await expect(bar).toContainText('4 selected');
	await bar.getByRole('button', { name: 'Assignee' }).click();
	await picker(page).getByRole('option', { name: /Ann Lee/ }).click();
	// DEMO-3 is Ann's already: nothing sent for it
	await expect.poll(() => jira.writes.filter((w) => w.body?.fields?.assignee?.accountId === 'ann').map((w) => w.path).sort()).toEqual(['api/2/issue/DEMO-1', 'api/2/issue/DEMO-2', 'api/2/issue/DEMO-4']);
	await page.keyboard.press('Escape');
	await expect(bar).toHaveCount(0);
});

test("insights: G I counts the view; an assignee's bar searches for their issues", async ({ page }) => {
	await fakeJira(page);
	await signIn(page);
	await row(page, 'DEMO-1').waitFor();
	await page.keyboard.press('g');
	await page.keyboard.press('i');
	await expect(page.getByRole('heading', { name: /overdue/i })).toContainText('1');
	// the site's Team field, found by its type, splits the view too
	await expect(page.locator('section').filter({ has: page.getByRole('heading', { name: /By team/ }) })).toContainText('Lyra');
	// the eye folds a card to its title, and unfolds it
	const due = page.locator('section').filter({ has: page.getByRole('heading', { name: /overdue/i }) });
	await due.getByRole('button', { name: 'Fold' }).click();
	await expect(due.getByRole('button', { name: /DEMO-2/ })).toHaveCount(0);
	await due.getByRole('button', { name: 'Unfold' }).click();
	await expect(due.getByRole('button', { name: /DEMO-2/ })).toBeVisible();
	// the period: done issues of the last two weeks, a month or a quarter
	await page.getByRole('group', { name: 'Period' }).getByRole('button', { name: '2 weeks' }).click();
	await expect(page.getByRole('button', { name: /Done · 14 days/ })).toBeVisible();
	await page.getByRole('button', { name: /Egor Tester 3/ }).click();
	await expect(page).toHaveURL(/\/search$/);
	await page.getByRole('button', { name: 'Show JQL' }).click();
	await expect(page.getByRole('searchbox', { name: 'Search Jira' })).toHaveValue(/-14d/);
	await expect(page.getByRole('searchbox', { name: 'Search Jira' })).toHaveValue(/assignee = "/);
	await expect(page.locator('main [data-key]')).toHaveCount(3);
});

test('? lists the keys', async ({ page }) => {
	await fakeJira(page);
	await signIn(page);
	await page.keyboard.press('?');
	await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toContainText('Log time');
});

test('the assignee picker: no assignee, then me, then the people known, at once; typing filters them here', async ({ page }) => {
	const jira = await fakeJira(page);
	await signIn(page);
	await row(page, 'DEMO-1').click();
	await detail(page).locator('[data-edit="assignee"]').waitFor();
	await page.keyboard.press('a');
	await expect(picker(page).getByRole('option')).toHaveText([/No assignee/, /Egor Tester/, /Ann Lee/]);
	await page.keyboard.type('an');
	await expect(picker(page).getByRole('option')).toHaveText([/Ann Lee/]);
	await expect.poll(() => jira.writes.length).toBe(0);
});

test('a new issue takes its assignee, priority and labels from the chips under the text', async ({ page }) => {
	const jira = await fakeJira(page);
	await signIn(page);
	await row(page, 'DEMO-1').waitFor();
	await page.keyboard.press('c');
	const form = page.getByRole('dialog', { name: 'New issue' });
	await form.getByLabel('Title').fill('Cache the avatars');
	await form.getByRole('button', { name: 'Assignee' }).click();
	await picker(page).getByRole('option', { name: /Ann Lee/ }).click();
	await form.getByRole('button', { name: 'Normal' }).click();
	await picker(page).getByRole('option', { name: /High/ }).click();
	await form.getByRole('button', { name: 'Labels' }).click();
	await page.keyboard.type('perf');
	await page.keyboard.press('Enter');
	await page.keyboard.press('Escape');
	await expect(form).toBeVisible();
	await form.getByRole('button', { name: 'Create issue' }).click();
	await expect(page).toHaveURL(/\/mine\/DEMO-6$/);
	expect(jira.writes.at(-1)?.body.fields).toMatchObject({ assignee: { accountId: 'ann' }, priority: { id: '1' }, labels: ['perf'] });
});

test('a sub-issue from the issue: a sub-task type first, its parent set, then on the list', async ({ page }) => {
	const jira = await fakeJira(page);
	await signIn(page);
	await row(page, 'DEMO-1').click();
	await detail(page).getByRole('button', { name: 'Add sub-issue' }).click();
	const form = page.getByRole('dialog', { name: 'New issue' });
	await expect(form).toContainText('Sub-issue of DEMO-1');
	await expect(form.getByRole('button', { name: 'Type, Sub-task' })).toBeVisible();
	await form.getByLabel('Title').fill('Write the test');
	await form.getByRole('button', { name: 'Create issue' }).click();
	await expect(detail(page).getByRole('heading', { name: /Sub-issues/ })).toBeVisible();
	await expect(detail(page)).toContainText('Write the test');
	expect(jira.writes.at(-1)?.body.fields).toMatchObject({ parent: { key: 'DEMO-1' }, issuetype: { id: '102' } });
});

test('a file deletes from its card, once confirmed', async ({ page }) => {
	const jira = await fakeJira(page);
	await signIn(page);
	await row(page, 'DEMO-2').click();
	page.once('dialog', (d) => d.accept());
	await detail(page).getByRole('button', { name: 'Delete before.png' }).click();
	await expect(detail(page).getByRole('link', { name: /before\.png/ })).toHaveCount(0);
	await expect.poll(() => jira.writes.at(-1)).toMatchObject({ method: 'DELETE', path: 'api/2/attachment/a0' });
});

test('many files slide: the arrows page through them, each shown while there is more that way', async ({ page }) => {
	const jira = await fakeJira(page);
	jira.issues[1].fields.attachment = Array.from({ length: 20 }, (_, n) => ({ id: `a${n}`, filename: `shot-${n}.png`, mimeType: 'image/png', size: 2048, created: '2026-12-02T10:00:00.000+0000' }));
	await signIn(page);
	await row(page, 'DEMO-2').click();
	const files = detail(page).getByRole('group', { name: 'Files' });
	await files.hover();
	await expect(files.getByRole('button', { name: 'Previous files' })).toHaveCount(0);
	await files.getByRole('button', { name: 'Next files' }).click();
	await expect(files.getByRole('button', { name: 'Previous files' })).toBeVisible();
});

test('⌘Z takes back the last change: an assignee, then several at once', async ({ page }) => {
	const jira = await fakeJira(page);
	await signIn(page);
	await row(page, 'DEMO-1').click();
	const assignee = detail(page).locator('[data-edit="assignee"]');
	await expect(assignee).toContainText('Egor Tester');
	await page.keyboard.press('a');
	await picker(page).getByRole('option', { name: /Ann Lee/ }).click();
	await expect(assignee).toContainText('Ann Lee');
	await page.keyboard.press('ControlOrMeta+z');
	await expect(assignee).toContainText('Egor Tester');
	await expect.poll(() => jira.writes.at(-1)?.body).toEqual({ fields: { assignee: { accountId: 'me' } } });
	await expect(page.getByRole('status')).toContainText('Undone: Assigning (DEMO-1)');

	// several, marked on the board: one undo
	await page.keyboard.press('Escape');
	await page.keyboard.press('2');
	await page.locator('main [data-key="DEMO-1"]').click({ modifiers: ['ControlOrMeta'] });
	await page.locator('main [data-key="DEMO-4"]').click({ modifiers: ['ControlOrMeta'] });
	const bar = page.getByRole('toolbar', { name: 'Selected issues' });
	await expect(bar).toContainText('2 selected');
	await bar.getByRole('button', { name: 'Priority' }).click();
	await picker(page).getByRole('option', { name: /High/ }).click();
	await expect.poll(() => jira.writes.filter((w) => w.body?.fields?.priority?.id === '1').length).toBe(2);
	await page.locator('body').click({ position: { x: 5, y: 5 } });
	await page.keyboard.press('ControlOrMeta+z');
	await expect.poll(() => jira.writes.filter((w) => w.body?.fields?.priority?.id === '2').length).toBe(2);
});

test('the list edits assignee, priority and labels on one row or the whole selection', async ({ page }) => {
	const jira = await fakeJira(page);
	await signIn(page);
	await page.getByRole('button', { name: 'Display' }).click();
	await page.getByRole('dialog', { name: 'Display' }).getByRole('button', { name: 'Assignee' }).click();
	await page.keyboard.press('Escape');
	await row(page, 'DEMO-1').locator('[data-prop="assignee"]').click();
	// the picker, not the issue
	await expect(page).not.toHaveURL(/DEMO-1/);
	await picker(page).getByRole('option', { name: /Ann Lee/ }).click();
	await expect.poll(() => jira.writes.at(-1)).toMatchObject({ path: 'api/2/issue/DEMO-1', body: { fields: { assignee: { accountId: 'ann' } } } });

	await row(page, 'DEMO-1').locator('[data-prop="labels"]').click();
	await page.keyboard.type('backend');
	await page.keyboard.press('Enter');
	await page.keyboard.press('Escape');
	await expect(row(page, 'DEMO-1')).toContainText('backend');

	// marked: one row's priority picker changes both
	await row(page, 'DEMO-2').click({ modifiers: ['ControlOrMeta'] });
	await row(page, 'DEMO-4').click({ modifiers: ['ControlOrMeta'] });
	await row(page, 'DEMO-4').locator('[data-prop="priority"]').click();
	await expect(picker(page).getByPlaceholder('Priority of 2 issues…')).toBeVisible();
	await picker(page).getByRole('option', { name: /High/ }).click();
	await expect.poll(() => jira.writes.filter((w) => w.body?.fields?.priority?.id === '1').map((w) => w.path).sort()).toEqual(['api/2/issue/DEMO-2', 'api/2/issue/DEMO-4']);
});

test('a row with no priority or labels still has a place to click for them', async ({ page }) => {
	const jira = await fakeJira(page);
	(jira.issues.find((i) => i.key === 'DEMO-4')!.fields as { priority: unknown }).priority = null;
	await signIn(page);
	await row(page, 'DEMO-4').getByLabel('No priority').click();
	await picker(page).getByRole('option', { name: /High/ }).click();
	await expect.poll(() => jira.writes.at(-1)).toMatchObject({ path: 'api/2/issue/DEMO-4', body: { fields: { priority: { id: '1' } } } });

	await row(page, 'DEMO-2').hover();
	await row(page, 'DEMO-2').locator('[data-prop="labels"]').click();
	await page.keyboard.type('docs');
	await page.keyboard.press('Enter');
	await page.keyboard.press('Escape');
	await expect(row(page, 'DEMO-2')).toContainText('docs');
});

test('a required person or labels of the create screen are picked in the form', async ({ page }) => {
	const jira = await fakeJira(page);
	await signIn(page);
	await row(page, 'DEMO-1').waitFor();
	await page.keyboard.press('c');
	const form = page.getByRole('dialog', { name: 'New issue' });
	await form.getByRole('button', { name: /^Type,/ }).click();
	await picker(page).getByRole('option', { name: /Bug/ }).click();
	await form.getByLabel('Title').fill('Crash on start');
	await form.getByRole('button', { name: 'Reviewer' }).click();
	await picker(page).getByRole('option', { name: /Ann Lee/ }).click();
	await form.getByRole('button', { name: 'Areas' }).click();
	await page.keyboard.type('ios');
	await page.keyboard.press('Enter');
	await page.keyboard.press('Escape');
	await expect(form.getByLabel('Areas')).toHaveText('ios');
	await form.getByRole('button', { name: 'Create issue' }).click();
	await expect(form).toBeHidden();
	expect(jira.writes.at(-1)?.body.fields).toMatchObject({ customfield_9: { accountId: 'ann' }, customfield_8: ['ios'] });
});

test('a card’s assignee changes on the board, without opening the issue', async ({ page }) => {
	const jira = await fakeJira(page);
	await signIn(page);
	await row(page, 'DEMO-1').waitFor();
	await page.keyboard.press('2');
	await page.getByRole('button', { name: 'Display' }).click();
	await page.getByRole('dialog', { name: 'Display' }).getByRole('button', { name: 'Assignee' }).click();
	await page.keyboard.press('Escape');
	await page.locator('main [data-key="DEMO-1"] [data-prop="assignee"]').click();
	await expect(page).not.toHaveURL(/DEMO-1/);
	await picker(page).getByRole('option', { name: /Ann Lee/ }).click();
	await expect.poll(() => jira.writes.at(-1)).toMatchObject({ path: 'api/2/issue/DEMO-1', body: { fields: { assignee: { accountId: 'ann' } } } });
});

test('a comment begun and left stays the issue’s draft, across issues and a reload', async ({ page }) => {
	await fakeJira(page);
	await signIn(page);
	await row(page, 'DEMO-2').click();
	await detail(page).locator('form .tiptap').click();
	await page.keyboard.type('Half a thought');
	await detail(page).getByRole('button', { name: 'Back to list' }).click();
	await row(page, 'DEMO-1').click();
	await expect(detail(page).locator('form .tiptap')).not.toContainText('Half a thought');
	await detail(page).getByRole('button', { name: 'Back to list' }).click();
	await row(page, 'DEMO-2').click();
	await expect(detail(page).locator('form .tiptap')).toContainText('Half a thought');
	await page.reload();
	await expect(detail(page).locator('form .tiptap')).toContainText('Half a thought');
	await detail(page).getByRole('button', { name: 'Comment', exact: true }).click();
	await expect(detail(page).locator('article')).toContainText('Half a thought');
	await page.reload();
	await expect(detail(page).locator('article')).toContainText('Half a thought');
	await expect(detail(page).locator('form .tiptap')).not.toContainText('Half a thought');
});

test('⌘Z still takes a change back after a reload', async ({ page }) => {
	const jira = await fakeJira(page);
	await signIn(page);
	await row(page, 'DEMO-1').click();
	const assignee = detail(page).locator('[data-edit="assignee"]');
	await expect(assignee).toContainText('Egor Tester');
	await page.keyboard.press('a');
	await picker(page).getByRole('option', { name: /Ann Lee/ }).click();
	await expect.poll(() => jira.writes.length).toBe(1);
	await page.reload();
	await expect(assignee).toContainText('Ann Lee');
	await page.keyboard.press('ControlOrMeta+z');
	await expect.poll(() => jira.writes.at(-1)?.body).toEqual({ fields: { assignee: { accountId: 'me' } } });
});

test('a board in Jira’s rank: a card dragged above another of its column stays there, and Jira ranks it', async ({ page }) => {
	const jira = await fakeJira(page);
	jira.filters = [{ id: '7', name: 'Ranked', jql: 'project = DEMO ORDER BY Rank ASC' }];
	await signIn(page);
	await page.locator('nav').getByRole('button', { name: 'Ranked' }).click();
	// DEMO-1 is on My issues too: the filter's page first
	await expect(page).toHaveURL(/\/f-7$/);
	await row(page, 'DEMO-1').waitFor();
	await page.keyboard.press('2');
	const open = page.locator('section[aria-label="Open"] [data-key]');
	await expect(open).toHaveCount(2);
	await page.locator('main [data-key="DEMO-2"]').dragTo(page.locator('main [data-key="DEMO-1"]'), { targetPosition: { x: 20, y: 3 } });
	await expect.poll(() => open.evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.key))).toEqual(['DEMO-2', 'DEMO-1']);
	await expect.poll(() => jira.writes.at(-1)).toMatchObject({ method: 'PUT', path: 'agile/1.0/issue/rank', body: { issues: ['DEMO-2'], rankBeforeIssue: 'DEMO-1' } });

	// My issues is by its update time: a card there has nowhere else in its column to go
	await page.locator('nav').getByRole('button', { name: 'My issues' }).click();
	await page.keyboard.press('2');
	await page.locator('main [data-key="DEMO-2"]').dragTo(page.locator('main [data-key="DEMO-1"]'), { targetPosition: { x: 20, y: 3 } });
	expect(jira.writes.filter((w) => w.path === 'agile/1.0/issue/rank')).toHaveLength(1);
});

test('⌘K names the site’s Start date field: a picker of its date fields, and the issues are fetched again', async ({ page }) => {
	await fakeJira(page);
	await signIn(page);
	await row(page, 'DEMO-1').waitFor();
	await page.keyboard.press('ControlOrMeta+k');
	await page.getByRole('textbox', { name: 'Quick find' }).fill('start date');
	await page.keyboard.press('Enter');
	await Promise.all([page.waitForEvent('load'), picker(page).getByRole('option', { name: 'Start date' }).click()]);
	await row(page, 'DEMO-1').waitFor();
	expect(await page.evaluate(() => JSON.parse(localStorage['jiro.siteFields']))).toEqual({ 'https://demo.atlassian.net': { start: 'customfield_3' } });
});

test('a Scrum board: its board the active sprint, its list the backlog by sprint; issues drag between them, sprints complete, start and are made', async ({ page }) => {
	const jira = await fakeJira(page);
	jira.scrum = true;
	jira.sprints = [
		{ id: 1, name: 'DEMO Sprint 1', state: 'active', startDate: '2026-12-01T12:00:00.000Z', endDate: '2026-12-14T12:00:00.000Z' },
		{ id: 2, name: 'DEMO Sprint 2', state: 'future' }
	];
	jira.issues[0].fields.customfield_6 = [jira.sprints[0]];
	await signIn(page);
	await page.getByRole('button', { name: 'DEMO board' }).click();
	await expect(page.locator('main [data-key]')).toHaveCount(1);
	await expect(row(page, 'DEMO-1')).toBeVisible();

	await page.getByRole('button', { name: 'Display' }).click();
	await page.getByRole('button', { name: 'List' }).click();
	await page.keyboard.press('Escape');
	const group = (name: RegExp) => page.locator('main section').filter({ has: page.getByRole('button', { name }) });
	await expect(group(/^DEMO Sprint 1 1/)).toContainText('Dec 1 – Dec 14');
	await expect(page.getByRole('button', { name: /^DEMO Sprint 2 0/ })).toBeVisible();
	await expect(page.getByRole('button', { name: /^Backlog 2/ })).toBeVisible();

	await row(page, 'DEMO-2').dragTo(group(/^DEMO Sprint 2/));
	await expect(group(/^DEMO Sprint 2/).locator('[data-key="DEMO-2"]')).toBeVisible();
	await expect.poll(() => jira.writes.at(-1)).toEqual({ method: 'POST', path: 'agile/1.0/sprint/2/issue', body: { issues: ['DEMO-2'] } });

	// Cancelling completion never moves anything, even with a destination chosen.
	const before = jira.writes.length;
	page.once('dialog', (d) => d.dismiss());
	await group(/^DEMO Sprint 1/).getByRole('button', { name: 'Complete sprint' }).click();
	await picker(page).getByRole('option', { name: 'DEMO Sprint 2' }).click();
	await expect(picker(page)).toHaveCount(0);
	expect(jira.writes).toHaveLength(before);
	page.on('dialog', (d) => d.accept());
	// DEMO-1 isn't done: it goes on to the next sprint
	await group(/^DEMO Sprint 1/).getByRole('button', { name: 'Complete sprint' }).click();
	await picker(page).getByRole('option', { name: 'DEMO Sprint 2' }).click();
	await expect(page.getByRole('button', { name: /^DEMO Sprint 1/ })).toHaveCount(0);
	await expect(group(/^DEMO Sprint 2 2/).locator('[data-key="DEMO-1"]')).toBeVisible();
	expect(jira.writes.slice(-2).map((w) => [w.path, w.body])).toEqual([['agile/1.0/sprint/2/issue', { issues: ['DEMO-1'] }], ['agile/1.0/sprint/1', { state: 'closed' }]]);

	await group(/^DEMO Sprint 2/).getByRole('button', { name: 'Start sprint' }).click();
	await expect(group(/^DEMO Sprint 2/).getByRole('button', { name: 'Complete sprint' })).toBeVisible();
	await group(/^Backlog/).getByRole('button', { name: 'Create sprint' }).click();
	await expect(page.getByRole('button', { name: /^DEMO Sprint 3 0/ })).toBeVisible();

	await page.getByRole('button', { name: 'Display' }).click();
	await page.getByRole('button', { name: 'Board', exact: true }).click();
	await page.keyboard.press('Escape');
	await expect(page.locator('main [data-key]')).toHaveCount(2);
});
