import { expect, test, type Page } from '@playwright/test';
import { fakeJira, signIn } from './jira.ts';

async function comment(page: Page) {
	const jira = await fakeJira(page);
	await signIn(page);
	await page.locator('main [data-key="DEMO-2"]').click();
	const form = page.locator('aside form');
	const editor = form.locator('.tiptap');
	await editor.click();
	return { editor, form, jira };
}

test('formatting follows focus and leaves the submit button under the mouse', async ({ page }) => {
	const jira = await fakeJira(page);
	await signIn(page);
	await page.locator('main [data-key="DEMO-2"]').click();
	const issue = page.locator('aside');
	const bar = issue.getByRole('group', { name: 'Formatting', exact: true });
	const form = issue.locator('form');
	const editor = form.locator('.tiptap');
	await expect(editor).toBeAttached();
	await expect(bar).toHaveCount(0);
	await issue.locator('.tiptap').first().click();
	await expect(bar).toHaveCount(1);
	await page.keyboard.press('Tab');
	await expect(bar.getByRole('button', { name: 'Checklist' })).toBeFocused();
	await editor.click();
	await expect(bar).toHaveCount(1);
	await page.keyboard.type('First draft');
	await form.getByRole('button', { name: 'Link', exact: true }).click();
	await expect(page.getByRole('textbox', { name: 'Link URL' })).toBeFocused();
	await expect(bar).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(editor).toBeFocused();
	const send = form.getByRole('button', { name: 'Comment', exact: true });
	await send.hover();
	await page.mouse.down();
	await expect(bar).toBeVisible();
	await page.mouse.up();
	await expect.poll(() => jira.writes.at(-1)?.body.body.content[0].content[0].text).toBe('First draft');
});

test('slash commands format the comment and stay out of Jira', async ({ page }) => {
	const { editor, jira } = await comment(page);
	await page.keyboard.type('/h2');
	await expect(page.getByRole('option', { name: 'Heading 2' })).toBeVisible();
	await page.keyboard.press('Enter');
	await page.keyboard.type('Linked work');
	await expect(editor.locator('h2')).toHaveText('Linked work');
	await page.keyboard.press('Enter');
	await page.keyboard.type('/warning');
	await page.keyboard.press('Enter');
	await page.keyboard.type('Confirm first');
	await expect(editor.locator('[data-panel="warning"]')).toHaveText('Confirm first');
	await page.keyboard.press('ControlOrMeta+Enter');
	await expect.poll(() => jira.writes.at(-1)?.body.body.content).toMatchObject([
		{ type: 'heading', attrs: { level: 2 }, content: [{ text: 'Linked work' }] },
		{ type: 'panel', attrs: { panelType: 'warning' }, content: [{ type: 'paragraph', content: [{ text: 'Confirm first' }] }] }
	]);
});

test('the link picker keeps selection and accepts a link without opening the command palette', async ({ page }) => {
	const { editor, jira } = await comment(page);
	await page.keyboard.type('Documentation');
	await page.keyboard.press('Shift+Home');
	await expect(page.getByRole('group', { name: 'Format selection' })).toBeVisible();
	await page.keyboard.press('ControlOrMeta+k');
	const url = page.getByRole('textbox', { name: 'Link URL' });
	await url.fill('not a url');
	await expect(page.getByRole('button', { name: 'Apply', exact: true })).toBeDisabled();
	await url.fill('https://example.org/doc');
	await url.press('Enter');
	await expect(editor.locator('a')).toHaveAttribute('href', 'https://example.org/doc');
	await expect(editor.locator('a')).toHaveText('Documentation');
	await expect(editor).toBeFocused();
	await page.keyboard.press('ControlOrMeta+Enter');
	await expect.poll(() => jira.writes.at(-1)?.body.body.content[0].content).toMatchObject([
		{ type: 'text', text: 'Documentation', marks: [{ type: 'link', attrs: { href: 'https://example.org/doc' } }] }
	]);
});

test('editing one smart link preserves duplicate URLs, other card types and opaque Jira data after reload', async ({ page }) => {
	const jira = await fakeJira(page);
	const url = 'https://example.org/before';
	const after = 'https://example.org/after?q=1#notes';
	const inline = { type: 'inlineCard', attrs: { url } };
	const block = { type: 'blockCard', attrs: { url, localId: 'original' } };
	const embed = { type: 'embedCard', attrs: { url, layout: 'center', width: 50 } };
	const opaque = { type: 'blockCard', attrs: { data: { name: 'Keep me' } } };
	const unsafe = { type: 'blockCard', attrs: { url: 'javascript:alert(1)' } };
	const description = jira.issues[1].fields.description;
	const paragraph = { type: 'paragraph', content: [inline, { type: 'text', text: ' and ' }, inline] };
	const content = [...description.content, paragraph, block, embed, opaque, unsafe];
	description.content = content as typeof description.content;
	await signIn(page);
	await page.locator('main [data-key="DEMO-2"]').click();
	const editor = page.locator('aside .tiptap').first();
	await editor.locator('p').first().click();
	await page.locator('aside').getByRole('button', { name: 'More formatting' }).first().click();
	await page.getByRole('option', { name: 'Edit smart link' }).click();
	const links = page.getByRole('combobox', { name: 'Smart link' });
	await expect(links.locator('option')).toHaveCount(4);
	await links.selectOption({ index: 2 });
	const target = page.getByRole('textbox', { name: 'Smart link URL' });
	await expect(target).toHaveValue(url);
	await target.fill('javascript:alert(1)');
	await expect(page.getByRole('button', { name: 'Apply', exact: true })).toBeDisabled();
	await target.fill(after);
	await target.press('Enter');
	await expect.poll(() => jira.writes.at(-1)?.body.fields?.description?.content).toEqual(
		content.map((node) => node === block ? { ...block, attrs: { ...block.attrs, url: after } } : node)
	);
	await page.reload();
	await expect(editor.getByRole('link', { name: after })).toHaveCount(1);
	await expect(editor.getByRole('link', { name: url })).toHaveCount(3);
});

test('a newly inserted smart link can be corrected before posting a comment', async ({ page }) => {
	const { editor, jira } = await comment(page);
	await page.keyboard.type('/smart');
	await page.keyboard.press('Enter');
	const target = page.getByRole('textbox', { name: 'Smart link URL' });
	await target.fill('https://example.org/first');
	await target.press('Enter');
	await expect(editor).toBeFocused();
	await page.keyboard.type(' /edit');
	await page.getByRole('option', { name: 'Edit smart link' }).click();
	await expect(target).toHaveValue('https://example.org/first');
	await target.fill('https://example.org/corrected');
	await target.press('Enter');
	await expect(editor).toBeFocused();
	await page.keyboard.press('ControlOrMeta+Enter');
	await expect.poll(() => jira.writes.at(-1)?.body.body.content[0].content[0]).toEqual({
		type: 'inlineCard', attrs: { url: 'https://example.org/corrected' }
	});
});

test('a table can gain a column before being posted as ADF', async ({ page }) => {
	const { editor, form, jira } = await comment(page);
	await page.keyboard.type('/table');
	await page.keyboard.press('Enter');
	await expect(editor.locator('th')).toHaveCount(2);
	await editor.locator('th').first().click();
	await page.keyboard.type('Name');
	await form.getByRole('button', { name: 'More formatting' }).click();
	await page.getByRole('option', { name: 'Add column right' }).click();
	await expect(editor.locator('th')).toHaveCount(3);
	await form.getByRole('button', { name: 'Comment', exact: true }).click();
	const header = () => jira.writes.at(-1)?.body.body.content.find((n: { type: string }) => n.type === 'table')?.content[0].content;
	await expect.poll(header).toHaveLength(3);
	expect(header()[0].content[0].content[0].text).toBe('Name');
});

test('insert an expandable section and edit its body immediately', async ({ page }) => {
	const { editor, jira } = await comment(page);
	await page.keyboard.type('/expand');
	await page.keyboard.press('Enter');
	const title = page.getByRole('textbox', { name: 'Section title' });
	await title.fill('Details');
	await title.press('Enter');
	await expect(editor.locator('button')).toHaveAttribute('aria-expanded', 'true');
	await expect(editor).toBeFocused();
	await page.keyboard.type('One detail');
	await page.keyboard.press('ControlOrMeta+Enter');
	await expect.poll(() => jira.writes.at(-1)?.body.body.content[0]).toMatchObject({
		type: 'expand', attrs: { title: 'Details' }, content: [{ type: 'paragraph', content: [{ text: 'One detail' }] }]
	});
});

test('image size and caption update one occurrence and preserve the original Jira media', async ({ page }) => {
	const jira = await fakeJira(page);
	const picture = { type: 'media', attrs: { id: 'm', collection: '', type: 'file', alt: 'before.png' } };
	jira.issues[1].fields.description.content.push({ type: 'mediaSingle', attrs: { layout: 'center' }, content: [picture] } as never);
	await signIn(page);
	await page.locator('main [data-key="DEMO-2"]').click();
	const description = page.locator('aside .tiptap').first();
	await description.locator('p').first().click();
	const options = async () => {
		await page.locator('aside').getByRole('button', { name: 'More formatting' }).first().click();
		await page.getByRole('option', { name: 'Image options' }).click();
	};
	await options();
	await page.getByLabel('Image width').press('Escape');
	await expect(page.getByLabel('Image width')).toHaveCount(0);
	await expect(description).toBeFocused();
	await options();
	await page.getByLabel('Image width').selectOption('50');
	await page.getByLabel('Caption').fill('Before the fix');
	await page.getByRole('button', { name: 'Apply', exact: true }).click();
	await expect(description.locator('.adf-caption')).toHaveText('Before the fix');
	await expect.poll(() => jira.writes.at(-1)?.body.fields?.description?.content?.[1]).toEqual({
		type: 'mediaSingle', attrs: { layout: 'center', width: 50, widthType: 'percentage' },
		content: [picture, { type: 'caption', content: [{ type: 'text', text: 'Before the fix' }] }]
	});
});

async function escapeFromLinkButton(page: Page) {
	await page.keyboard.press('ControlOrMeta+k');
	const link = page.getByRole('dialog', { name: 'Link URL' });
	await expect(link.getByRole('textbox')).toBeFocused();
	await page.keyboard.press('Tab');
	await expect(link.getByRole('button', { name: 'Cancel' })).toBeFocused();
	await page.keyboard.press('Escape');
	await expect(link).toHaveCount(0);
}

test('Escape from a formatting button keeps an unsaved new issue', async ({ page }) => {
	const jira = await fakeJira(page);
	await signIn(page);
	await page.locator('main [data-key="DEMO-1"]').waitFor();
	await page.keyboard.press('c');
	const create = page.getByRole('dialog', { name: 'New issue' });
	await create.getByLabel('Title').fill('Keep the title');
	const editor = create.locator('.tiptap');
	await editor.click();
	await page.keyboard.type('Keep the description');
	await escapeFromLinkButton(page);
	await expect(editor).toBeFocused();
	await expect(editor).toHaveText('Keep the description');
	await expect(create.getByLabel('Title')).toHaveValue('Keep the title');
	expect(jira.writes).toHaveLength(0);
});

test('Escape from a formatting button keeps an unsaved comment edit', async ({ page }) => {
	const { form, jira } = await comment(page);
	await page.keyboard.type('Before');
	await form.getByRole('button', { name: 'Comment', exact: true }).click();
	const mine = page.locator('aside article', { hasText: 'Before' });
	await mine.hover();
	await mine.getByRole('button', { name: 'Edit comment' }).click();
	const editor = mine.locator('.tiptap');
	await editor.click();
	await page.keyboard.press('End');
	await page.keyboard.type(' and after');
	await escapeFromLinkButton(page);
	await expect(editor).toBeFocused();
	await expect(editor).toHaveText('Before and after');
	expect(jira.writes).toHaveLength(1);
});
