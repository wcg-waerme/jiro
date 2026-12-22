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

test('Jira clipboard HTML preserves formatting and links in lists without loading foreign content', async ({ page }) => {
	const { editor, jira } = await comment(page);
	let requested = false;
	await page.route('https://untrusted.invalid/**', (route) => { requested = true; return route.abort(); });
	await editor.evaluate((el) => {
		const clipboardData = new DataTransfer();
		clipboardData.items.add(new File(['preview'], 'page.png', { type: 'image/png' }));
		clipboardData.setData('text/plain', 'fallback');
		clipboardData.setData('text/html', `<div data-pm-slice='1 1 ["expand",{"title":"fake"}]'>
			<p><span style="font-weight:700">Check</span> <a href="javascript:alert(1)">this</a></p>
			<ol start="4"><li><p><a href="https://example.org/doc" onclick="alert(1)">Docs</a></p></li>
			<li><p><em>Review</em></p></li></ol><script>window.bad = true</script>
			<img src="https://untrusted.invalid/pixel" onerror="alert(1)"><iframe src="https://untrusted.invalid/frame"></iframe>
		</div>`);
		el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
	});
	await expect(editor.locator('strong')).toHaveText('Check');
	await expect(editor.locator('ol li')).toHaveCount(2);
	await expect(editor.locator('a')).toHaveAttribute('href', 'https://example.org/doc');
	await expect(editor.locator('script,img,iframe,[onclick],.adf-expand')).toHaveCount(0);
	await page.keyboard.press('ControlOrMeta+Enter');
	await expect.poll(() => jira.writes.at(-1)?.body.body.content).toMatchObject([
		{ type: 'paragraph', content: [{ text: 'Check', marks: [{ type: 'strong' }] }, { text: ' this' }] },
		{ type: 'orderedList', attrs: { order: 4 }, content: [
			{ type: 'listItem', content: [{ content: [{ text: 'Docs', marks: [{ type: 'link', attrs: { href: 'https://example.org/doc' } }] }] }] },
			{ type: 'listItem', content: [{ content: [{ text: 'Review', marks: [{ type: 'em' }] }] }] }
		] }
	]);
	expect(requested).toBe(false);
});

test('Jira clipboard ADF wins over text when supported and falls back on malformed input', async ({ page }) => {
	const { editor, jira } = await comment(page);
	await editor.evaluate((el) => {
		for (const [adf, text] of [
			[JSON.stringify({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Review', marks: [{ type: 'strong' }] }] }] }), 'ignored'],
			['{', ' tomorrow']
		]) {
			const clipboardData = new DataTransfer();
			if (text === 'ignored') clipboardData.items.add(new File(['preview'], 'render.png', { type: 'image/png' }));
			clipboardData.setData('application/vnd.atlaskit.adf+json', adf);
			clipboardData.setData('text/plain', text);
			el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
		}
	});
	await expect(editor).toHaveText('Review tomorrow');
	await page.keyboard.press('ControlOrMeta+Enter');
	await expect.poll(() => jira.writes.at(-1)?.body.body.content[0].content[0].marks).toEqual([{ type: 'strong' }]);
});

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

test('formatted image captions render links and keep unknown content when editing one occurrence', async ({ page }) => {
	const jira = await fakeJira(page);
	const picture = { type: 'media', attrs: { type: 'file', alt: 'before.png', id: 'm', collection: '' } };
	const caption = { type: 'caption', attrs: { localId: 'original' }, content: [
		{ type: 'text', text: 'Docs', marks: [{ type: 'link', attrs: { href: 'https://example.org/docs', title: 'Docs' } }] },
		{ type: 'inlineExtension', attrs: { extensionKey: 'opaque', extensionType: 'example' } },
		{ type: 'text', text: ' sample' }
	] };
	const single = { type: 'mediaSingle', attrs: { layout: 'center' }, content: [picture, caption] };
	jira.issues[1].fields.description.content.push(single as never, single as never);
	await signIn(page);
	await page.locator('main [data-key="DEMO-2"]').click();
	const description = page.locator('aside .tiptap').first();
	await expect(description.locator('.adf-caption a')).toHaveCount(2);
	await description.locator('p').first().click();
	await page.locator('aside').getByRole('button', { name: 'More formatting' }).first().click();
	await page.getByRole('option', { name: 'Image options' }).click();
	await page.getByLabel('Image', { exact: true }).selectOption({ index: 1 });
	const field = page.getByRole('textbox', { name: 'Caption' });
	await field.click();
	await expect(field.locator('.ProseMirror-selectednode')).toHaveCount(0);
	// Collapse at the end of the whole caption, regardless of where this line wraps.
	await field.press('ControlOrMeta+a');
	await field.press('ArrowRight');
	await page.getByRole('group', { name: 'Text formatting' }).getByRole('button', { name: 'Bold' }).click();
	await page.keyboard.type(' updated');
	await page.getByRole('button', { name: 'Apply', exact: true }).click();
	const updated = { type: 'text', text: ' updated', marks: [{ type: 'strong' }] };
	await expect.poll(() => jira.writes.at(-1)?.body.fields?.description?.content?.slice(-2)).toEqual([
		single, { ...single, content: [picture, { ...caption, content: [...caption.content, updated] }] }
	]);
	await page.reload();
	await expect(description.locator('.adf-caption strong')).toHaveText('updated');
	await expect(description.locator('.adf-caption a').last()).toHaveAttribute('href', 'https://example.org/docs');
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

test('selecting a published comment cannot copy private issue previews into a plain reply', async ({ page }) => {
	const jira = await fakeJira(page);
	const url = 'https://demo.atlassian.net/browse/DEMO-2';
	const { body } = jira.issues[0].fields.comment.comments[0];
	Object.assign(body, { content: [
		{ type: 'paragraph', content: [{ type: 'text', text: 'See ' }, { type: 'inlineCard', attrs: { url } }] },
		{ type: 'blockCard', attrs: { url } }
	] });
	await signIn(page);
	await page.locator('main [data-key="DEMO-1"]').click();
	const comment = page.locator('article[data-comment-id="c1"] .tiptap');
	await expect(comment.locator('.adf-card')).toHaveCount(2);
	const copied = await comment.evaluate((el) => {
		const range = document.createRange();
		range.selectNodeContents(el);
		const selection = window.getSelection()!;
		selection.removeAllRanges();
		selection.addRange(range);
		const div = document.createElement('div');
		div.append(range.cloneContents());
		return [selection.toString(), div.innerHTML];
	});
	expect(copied[0].trim().split(/\s+/)).toEqual(['See', url, url]);
	for (const content of copied) {
		expect(content).toContain(url);
		expect(content).not.toContain(jira.issues[1].fields.summary);
		expect(content).not.toContain('adf-card-status');
	}
});

test('a pasted smart link uses local Jira context without sharing it when copied or posted', async ({ page }) => {
	const { editor, form, jira } = await comment(page);
	const url = 'https://demo.atlassian.net/browse/DEMO-1';
	const title = jira.issues[0].fields.summary;
	await page.keyboard.type('Before ');
	await editor.evaluate((el, url) => {
		const clipboardData = new DataTransfer();
		clipboardData.setData('text/plain', url);
		el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
	}, url);
	const link = editor.locator('.adf-card');
	await expect(link).toContainText(title);
	await expect(link.locator('.adf-card-status')).toHaveText(jira.issues[0].fields.status.name);
	await page.keyboard.type(' after');
	await page.keyboard.press('ControlOrMeta+a');
	const copied = await editor.evaluate((el) => {
		const clipboardData = new DataTransfer();
		el.dispatchEvent(new ClipboardEvent('copy', { clipboardData, bubbles: true, cancelable: true }));
		return [clipboardData.getData('text/html'), clipboardData.getData('text/plain')];
	});
	for (const content of copied) {
		expect(content).toContain(url);
		expect(content).not.toContain(title);
	}
	await page.keyboard.press('ArrowRight');
	for (const mode of ['Card', 'Embed', 'URL']) {
		await form.getByRole('button', { name: 'More formatting' }).click();
		await page.getByRole('option', { name: 'Edit smart link' }).click();
		await page.getByRole('button', { name: mode, exact: true }).click();
		await page.getByRole('button', { name: 'Apply', exact: true }).click();
		if (mode !== 'URL') {
			await expect(link).toHaveAttribute('data-node-type', mode === 'Card' ? 'blockCard' : 'embedCard');
			await expect(link.locator('.adf-card-source')).toHaveText('demo.atlassian.net');
		}
	}
	await expect(link).toHaveCount(0);
	await expect(editor.getByRole('link')).toHaveText(url);
	await expect(editor).toBeFocused();
	await page.keyboard.press('ArrowLeft');
	await page.keyboard.press('ControlOrMeta+k');
	await expect(page.getByRole('textbox', { name: 'Smart link URL' })).toHaveValue(url);
	await page.getByRole('button', { name: 'Inline', exact: true }).click();
	await page.getByRole('button', { name: 'Apply', exact: true }).click();
	await expect(link).toHaveAttribute('data-node-type', 'inlineCard');
	await expect(editor).toBeFocused();
	await page.keyboard.press('ControlOrMeta+z');
	await expect(editor.getByRole('link')).toHaveText(url);
	await expect(editor).toContainText('Before');
	await expect(editor).toContainText('after');
	await expect(editor).toBeFocused();
	await page.keyboard.press('ControlOrMeta+Enter');
	await expect.poll(() => jira.writes.at(-1)?.body.body.content).toEqual([
		{ type: 'paragraph', content: [{ type: 'text', text: 'Before ' }] },
		{ type: 'paragraph', content: [{ type: 'text', text: url, marks: [{ type: 'link', attrs: { href: url } }] }] },
		{ type: 'paragraph', content: [{ type: 'text', text: ' after' }] }
	]);
	expect(JSON.stringify(jira.writes.at(-1)?.body)).not.toContain(title);
});

test('smart link display changes preserve Jira provider data, protect list queries and ignore foreign issues', async ({ page }) => {
	const jira = await fakeJira(page);
	const url = 'https://foreign.invalid/browse/DEMO-1';
	let requested = false;
	await page.route('https://foreign.invalid/**', (route) => { requested = true; return route.abort(); });
	const data = { data: { name: 'External report', summary: '<b>Report</b>', url: [{ href: url }] }, meta: { access: 'original' } };
	const block = { type: 'blockCard', attrs: { data } };
	const list = { type: 'blockCard', attrs: { url, datasource: { id: 'list', parameters: { query: 'example' } } } };
	const description = jira.issues[1].fields.description;
	const original = [...description.content];
	description.content = [...original, block, list] as typeof description.content;
	await signIn(page);
	await page.locator('main [data-key="DEMO-2"]').click();
	const editor = page.locator('aside .tiptap').first();
	const card = editor.locator('.adf-card').first();
	await expect(card).toContainText('External report');
	await expect(card).toContainText('<b>Report</b>');
	await expect(card).not.toContainText(jira.issues[0].fields.summary);
	await editor.locator('p').first().click();
	await page.locator('aside').getByRole('button', { name: 'More formatting' }).first().click();
	await page.getByRole('option', { name: 'Edit smart link' }).click();
	await expect(page.getByRole('combobox', { name: 'Smart link' })).toHaveCount(0);
	await expect(page.getByRole('textbox', { name: 'Smart link URL' })).toHaveAttribute('readonly');
	await expect(page.getByRole('group', { name: 'Link display' }).getByRole('button')).toHaveCount(2);
	await page.getByRole('button', { name: 'Inline', exact: true }).click();
	await page.getByRole('button', { name: 'Apply', exact: true }).click();
	await expect.poll(() => jira.writes.at(-1)?.body.fields?.description?.content).toEqual([
		...original, { type: 'paragraph', content: [{ type: 'inlineCard', attrs: { data } }] }, list
	]);
	await page.reload();
	await expect(card).toHaveAttribute('data-node-type', 'inlineCard');
	await expect(card).toContainText('External report');
	expect(requested).toBe(false);
});

test('pasting Jira smart link HTML keeps card types and ordinary named links separate', async ({ page }) => {
	const { editor, jira } = await comment(page);
	await editor.evaluate((el) => {
		const clipboardData = new DataTransfer();
		clipboardData.setData('text/html', '<p><a data-card-appearance="inline" href="https://example.org/a">Preview</a> <a href="https://example.org/b">Docs</a></p>' +
			'<div data-node-type="blockCard" data-card-url="https://example.org/c">Card</div>' +
			'<a data-node-type="embedCard" data-card-url="https://example.org/d" href="https://example.org/d">Embed</a>');
		el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
	});
	await expect(editor.locator('.adf-card')).toHaveCount(3);
	await expect(editor.getByRole('link', { name: 'Docs' })).toBeVisible();
	await page.keyboard.press('ControlOrMeta+Enter');
	await expect.poll(() => jira.writes.at(-1)?.body.body.content).toMatchObject([
		{ type: 'paragraph', content: [{ type: 'inlineCard', attrs: { url: 'https://example.org/a' } }, { text: ' ' }, { text: 'Docs', marks: [{ type: 'link' }] }] },
		{ type: 'blockCard', attrs: { url: 'https://example.org/c' } },
		{ type: 'embedCard', attrs: { url: 'https://example.org/d', layout: 'center' } }
	]);
});
