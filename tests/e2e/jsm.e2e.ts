import { expect, test, type Page } from '@playwright/test';
import { fakeJira, signIn } from './jira.ts';

async function serviceDesk(page: Page) {
	const jira = await fakeJira(page);
	const issue = jira.issues[0];
	issue.fields.project.projectTypeKey = 'service_desk';
	const api = { agent: true, request: true, refuse: false, loseResponse: false, posts: [] as { public: boolean; body: string }[] };
	await page.route(/\/api\/2\/mypermissions\?/, (route) => route.fulfill({ json: { permissions: {
		ADD_COMMENTS: { havePermission: true }, SERVICEDESK_AGENT: { havePermission: api.agent },
		CREATE_ATTACHMENTS: { havePermission: true }, EDIT_OWN_COMMENTS: { havePermission: true }
	} } }));
	await page.route(/\/servicedeskapi\/request\/DEMO-1(?:\/comment)?(?:\?.*)?$/, (route) => {
		const req = route.request();
		if (!api.request) return route.fulfill({ json: {}, status: 404 });
		if (req.url().endsWith('/DEMO-1')) return route.fulfill({ json: { issueKey: 'DEMO-1', serviceDeskId: '4' } });
		if (req.method() === 'GET') return route.fulfill({ json: { start: 0, isLastPage: true, values: [{ id: 'c1', public: true }] } });
		expect(req.url()).toMatch(/\/DEMO-1\/comment$/);
		const payload = req.postDataJSON();
		api.posts.push(payload);
		if (api.refuse) return route.fulfill({ json: { errorMessage: 'Request has closed' }, status: 403 });
		const id = 'jsm-' + api.posts.length;
		const body = { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: payload.body }] }] };
		issue.fields.comment.comments.push({ id, body, created: new Date().toISOString(), author: { accountId: 'me', displayName: 'Agent' }, jsdPublic: payload.public } as any);
		issue.fields.updated = new Date().toISOString();
		if (api.loseResponse) return route.abort('connectionreset');
		return route.fulfill({ status: 201, json: { id, ...payload } });
	});
	const start = async () => {
		await signIn(page);
		await page.locator('main [data-key="DEMO-1"]').click();
	};
	return { api, jira, start };
}

test('service requests keep internal and customer drafts separate and show confirmed visibility after reload', async ({ page }) => {
	await page.setViewportSize({ width: 382, height: 580 });
	const { api, jira, start } = await serviceDesk(page);
	await start();
	const note = page.getByRole('textbox', { name: 'Internal note' });
	const customer = page.getByRole('textbox', { name: 'Customer reply' });
	const change = page.getByRole('button', { name: 'Reply to customer' });
	const article = (text: string) => page.locator('aside article').filter({ hasText: text });
	await expect(article('Looks good to me')).toContainText('Visible to customers');
	await note.fill('Check our service logs');
	await change.click();
	await expect(customer).toHaveText('');
	await customer.fill('Thanks for reporting this');
	await expect(page.getByText('Draft in this browser')).toBeVisible();
	await page.reload();
	await expect(note).toHaveValue('Check our service logs');
	await page.getByRole('button', { name: 'Save internal note' }).click();
	await expect(article('Check our service logs')).toContainText('Internal note');
	await expect(note).toHaveValue('');
	await change.click();
	await expect(customer).toHaveText('Thanks for reporting this');
	await page.getByRole('button', { name: 'Send reply' }).click();
	await expect(article('Thanks for reporting this')).toContainText('Visible to customers');
	await expect(note).toHaveValue('');
	await page.reload();
	await expect(article('Check our service logs')).toContainText('Internal note');
	await expect(article('Thanks for reporting this')).toContainText('Visible to customers');
	await change.click();
	await expect(customer).toHaveText('');
	expect(api.posts).toEqual([{ public: false, body: 'Check our service logs' }, { public: true, body: 'Thanks for reporting this' }]);
	expect(jira.writes.filter((w) => w.path.endsWith('/comment'))).toEqual([]);
});

test('missing request or agent permission never falls back to generic comments', async ({ page }) => {
	const { api, jira, start } = await serviceDesk(page);
	api.request = false;
	await start();
	await expect(page.getByText('No agent access to this request.')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Comment', exact: true })).toHaveCount(0);
	api.request = true;
	api.agent = false;
	await page.reload();
	await expect(page.getByText('No agent access to this request.')).toBeVisible();
	api.agent = true;
	await page.getByRole('button', { name: 'Retry', exact: true }).click();
	const note = page.getByRole('textbox', { name: 'Internal note' });
	await note.fill('Private draft');
	api.agent = false;
	await note.press('Control+Enter');
	await expect(page.getByText(/Nothing was sent/)).toBeVisible();
	await expect(note).toHaveValue('Private draft');
	expect(api.posts).toEqual([]);
	expect(jira.writes).toEqual([]);
});

test('refused and unconfirmed JSM replies retain their draft without replay', async ({ page }) => {
	const { api, jira, start } = await serviceDesk(page);
	await start();
	const change = page.getByRole('button', { name: 'Reply to customer' });
	const reply = page.getByRole('textbox', { name: 'Customer reply' });
	await change.click();
	await reply.fill('Confirm the date');
	api.refuse = true;
	await reply.press('Control+Enter');
	await expect(page.locator('aside form [role=alert]')).toBeVisible();
	await expect(reply).toHaveText('Confirm the date');
	api.refuse = false;
	api.loseResponse = true;
	await reply.press('Control+Enter');
	await expect(page.getByText(/Check the request before sending again/)).toBeVisible();
	await page.reload();
	await expect(page.locator('aside article').filter({ hasText: 'Confirm the date' })).toHaveCount(1);
	await expect(page.getByRole('textbox', { name: 'Internal note' })).toHaveValue('');
	await change.click();
	await expect(reply).toHaveText('Confirm the date');
	expect(api.posts).toHaveLength(2);
	expect(jira.writes).toEqual([]);
});

async function moveRequest(page: Page, extra = {}) {
	const { api, jira, start } = await serviceDesk(page);
	const fields = {
		customfield_561: { name: 'Next review', required: true, schema: { type: 'datetime' }, operations: ['set'] },
		customfield_562: { name: 'Next audit', required: false, schema: { type: 'date' } },
		customfield_563: { name: 'Locations', schema: { type: 'array', items: 'option' }, allowedValues: [{ id: 'a', value: 'A' }, { id: 'b', value: 'B' }] },
		...extra
	};
	await page.route('**/issue/DEMO-1/transitions?**', (route) => route.fulfill({ json: { transitions: [
		{ id: '2', fields: {} }, { id: '3', hasScreen: true, fields }
	] } }));
	await start();
	const move = async () => {
		await expect(page.locator('aside [data-status-button]')).toContainText('Open');
		await page.keyboard.press('s');
		await page.getByRole('option', { name: /Done/ }).click();
		const form = page.getByRole('dialog', { name: 'Move DEMO-1 to Done' });
		await expect(form).toBeVisible();
		return form;
	};
	return { api, jira, move };
}

test('the chosen Jira transition asks before moving and sends only the selected audience after confirmation', async ({ page }) => {
	await page.setViewportSize({ width: 382, height: 580 });
	const { api, jira, move } = await moveRequest(page);
	const first = await move();
	await first.getByRole('button', { name: 'Move', exact: true }).click();
	await expect(first).toBeVisible();
	await first.getByRole('button', { name: 'Cancel' }).click();
	await expect(first).toBeHidden();
	const form = await move();
	const value = '2027-01-21T11:35';
	await form.getByLabel('Next review').fill(value);
	await form.getByLabel('Locations').selectOption(['a', 'b']);
	await form.getByLabel('After the move').selectOption('internal');
	await form.getByLabel('Internal note').fill('Never send this to the customer');
	await form.getByLabel('After the move').selectOption('public');
	await expect(form.getByLabel('Customer reply')).toHaveValue('');
	await form.getByLabel('Customer reply').fill('We fixed it');
	expect(jira.writes).toEqual([]);
	expect(api.posts).toEqual([]);
	await form.getByRole('button', { name: 'Move and send reply' }).click();
	await expect.poll(() => api.posts).toEqual([{ public: true, body: 'We fixed it' }]);
	expect(jira.writes.map((w) => w.body)).toEqual([{ transition: { id: '3' }, fields: {
		customfield_561: await page.evaluate((v) => new Date(v).toISOString().replace('Z', '+0000'), value),
		customfield_563: [{ id: 'a' }, { id: 'b' }]
	} }]);
	await page.reload();
	await expect(page.locator('aside [data-status-button]')).toContainText('Done');
	await expect(page.getByRole('textbox', { name: 'Internal note' })).toHaveValue('Never send this to the customer');
	await expect(page.locator('aside article').filter({ hasText: 'We fixed it' })).toContainText('Visible to customers');
});

test('refusals keep notes private, including when only the move succeeded', async ({ page }) => {
	const { api, jira, move } = await moveRequest(page);
	for (const attempt of [1, 2]) {
		const form = await move();
		await form.getByLabel('Next review').fill('2027-01-21T11:35');
		await form.getByLabel('After the move').selectOption('internal');
		await form.getByLabel('Internal note').fill('Private ' + attempt);
		jira.refuse = attempt === 1 ? { status: 400, body: { errorMessages: ['Blocked by workflow'] } } : null;
		api.refuse = true;
		await form.getByRole('button', { name: 'Move and save note' }).click();
		await expect(page.locator('aside').getByLabel('Internal note', { exact: true })).toHaveValue(attempt === 1 ? 'Private 1' : 'Private 2\nPrivate 1');
		if (attempt === 1) expect(api.posts).toEqual([]);
	}
	await expect(page.getByRole('alert')).toContainText('DEMO-1 moved');
	await page.reload();
	await expect(page.locator('aside [data-status-button]')).toContainText('Done');
	await expect(page.getByRole('textbox', { name: 'Internal note' })).toHaveValue('Private 2\nPrivate 1');
	expect(api.posts).toEqual([{ public: false, body: 'Private 2' }]);
});

test('a mandatory workflow comment requiring an atomic transition stays in Jira', async ({ page }) => {
	const { api, jira, move } = await moveRequest(page, { comment: { name: 'Justification', required: true, schema: { type: 'string' } } });
	const form = await move();
	await expect(form.getByRole('alert')).toContainText('Justification');
	await expect(form.getByRole('link', { name: 'Open in Jira' })).toHaveAttribute('href', /\/browse\/DEMO-1$/);
	await expect(form.getByRole('button', { name: /Move/ })).toHaveCount(0);
	expect(jira.writes).toEqual([]);
	expect(api.posts).toEqual([]);
});

test('signing out warns about unsent notes and cancelling preserves the draft', async ({ page }) => {
	const { start } = await serviceDesk(page);
	await start();
	await page.getByRole('textbox', { name: 'Internal note' }).fill('Not sent');
	await page.locator('aside').getByRole('button', { name: 'Back to list' }).click();
	await page.locator('[popovertarget="workspace"]').click();
	const prompt = page.waitForEvent('dialog').then(async (dialog) => { await dialog.dismiss(); return dialog.message(); });
	await page.getByRole('button', { name: 'Sign out of demo' }).click({ noWaitAfter: true });
	expect(await prompt).toContain('unsent');
	await page.locator('main [data-key="DEMO-1"]').click();
	await expect(page.getByRole('textbox', { name: 'Internal note' })).toHaveValue('Not sent');
});

test('files stay with their audience, wait for send and use only temporary JSM uploads', async ({ page }) => {
	await page.setViewportSize({ width: 382, height: 580 });
	const { api, jira, start } = await serviceDesk(page);
	const uploads: string[] = [];
	const deliveries: unknown[] = [];
	await page.route('**/servicedeskapi/servicedesk/4/attachTemporaryFile', async (route) => {
		const payload = route.request().postDataBuffer()?.toString() ?? '';
		uploads.push(payload.match(/filename="([^"]+)"/)?.[1] ?? '');
		await route.fulfill({ json: { temporaryAttachments: [{ temporaryAttachmentId: 'tmp-' + uploads.length }] } });
	});
	await page.route('**/servicedeskapi/request/DEMO-1/attachment', async (route) => {
		const message = route.request().postDataJSON();
		deliveries.push(message);
		return route.fulfill({ status: 201, json: {
			comment: { id: String(deliveries.length), public: message.public }, attachments: { values: [{ filename: uploads.at(-1) }], isLastPage: true }
		} });
	});
	await start();
	const picker = page.getByLabel('Request attachments');
	const button = (name: string) => page.getByRole('button', { name, exact: true });
	const file = (name: string) => ({ name, buffer: Buffer.from('Synthetic'), mimeType: 'text/plain' });
	await expect(button('Attach to issue')).toHaveCount(0);
	await page.getByLabel('Internal note', { exact: true }).fill('Diagnostic');
	await picker.setInputFiles([file('private.txt'), file('old.txt')]);
	await button('Remove old.txt').click();
	await button('Reply to customer').click();
	await expect(page.getByText('private.txt')).toHaveCount(0);
	await expect(button('Send reply')).toBeDisabled();
	await page.getByLabel('Customer reply').evaluate((el) => {
		const data = new DataTransfer();
		data.items.add(new File(['Synthetic'], 'answer.txt', { type: 'text/plain' }));
		el.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
	});
	await expect(button('Remove answer.txt')).toBeVisible();
	expect(uploads).toEqual([]);
	await button('Send reply').click();
	await expect(button('Remove private.txt')).toBeVisible();
	await button('Save internal note').click();
	await expect(button('Remove private.txt')).toHaveCount(0);
	expect(uploads).toEqual(['answer.txt', 'private.txt']);
	expect(deliveries).toEqual([
		{ public: true, temporaryAttachmentIds: ['tmp-1'] },
		{ public: false, temporaryAttachmentIds: ['tmp-2'], additionalComment: { body: 'Diagnostic' } }
	]);
	expect(api.posts).toEqual([]);
	expect(jira.writes).toEqual([]);
});

test('customer replies paste editable Jira content instead of the clipboard preview and still accept images', async ({ page }) => {
	const { api, jira, start } = await serviceDesk(page);
	await start();
	await page.getByRole('button', { name: 'Reply to customer' }).click();
	const editor = page.getByRole('textbox', { name: 'Customer reply' });
	const paste = (format: 'adf' | 'html' | 'image') => editor.evaluate((el, format) => {
		const clipboardData = new DataTransfer();
		clipboardData.items.add(new File(['png'], 'image.png', { type: 'image/png' }));
		if (format === 'html') clipboardData.setData('text/html', '<p><strong>Ready</strong></p>');
		if (format === 'adf') {
			clipboardData.setData('application/vnd.atlaskit.adf+json', JSON.stringify({
				type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Ready', marks: [{ type: 'strong' }] }] }]
			}));
			clipboardData.setData('text/plain', 'fallback');
		}
		el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
	}, format);
	const image = page.getByRole('button', { name: 'Remove image.png' });
	for (const format of ['adf', 'html'] as const) {
		await paste(format);
		await expect(image).toHaveCount(0);
		await expect(editor.locator('strong')).toHaveText('Ready');
		await editor.fill('');
	}
	await paste('image');
	await expect(image).toBeVisible();
	await expect(page.getByRole('button', { name: 'Send reply' })).toBeEnabled();
	expect(api.posts).toEqual([]);
	expect(jira.writes).toEqual([]);
});

test('formatted replies refuse files at the picker, paste and drop without flattening the draft', async ({ page }) => {
	const { api, jira, start } = await serviceDesk(page);
	await start();
	await page.getByRole('button', { name: 'Reply to customer' }).click();
	const editor = page.getByRole('textbox', { name: 'Customer reply' });
	await editor.fill('Service restored');
	await editor.press('ControlOrMeta+a');
	await editor.press('ControlOrMeta+b');
	const attach = page.getByRole('button', { name: 'Attach files' });
	await expect(attach).toBeDisabled();
	await expect(page.getByLabel('Request attachments')).toBeDisabled();
	const send = page.getByRole('button', { name: 'Send reply' });
	for (const type of ['paste', 'drop']) {
		const cancelled = await editor.evaluate((el, type) => {
			const data = new DataTransfer();
			data.items.add(new File(['png'], 'file.png', { type: 'image/png' }));
			const event = type === 'paste'
				? new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })
				: new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true });
			return !el.dispatchEvent(event);
		}, type);
		expect(cancelled).toBe(true);
		await expect(page.getByText(/No files added/)).toBeVisible();
		await expect(send).toBeDisabled();
		await editor.press('Control+Enter');
		await expect(page.getByRole('button', { name: 'Remove file.png' })).toHaveCount(0);
		if (type === 'paste') {
			await page.getByRole('button', { name: 'Dismiss', exact: true }).click();
			await expect(send).toBeEnabled();
		}
		await expect(editor.locator('strong')).toHaveText('Service restored');
	}
	await editor.press('ControlOrMeta+a');
	await editor.press('ControlOrMeta+b');
	await expect(attach).toBeEnabled();
	await expect(page.getByText(/No files added/)).toHaveCount(0);
	await expect(send).toBeEnabled();
	await expect(editor).toHaveText('Service restored');
	expect(api.posts).toEqual([]);
	expect(jira.writes).toEqual([]);
});

test('attachments accept only plain replies and removing the last file restores the editor', async ({ page }) => {
	await page.setViewportSize({ width: 382, height: 580 });
	const { api, jira, start } = await serviceDesk(page);
	const deliveries: unknown[] = [];
	let uploads = 0;
	await page.route('**/servicedeskapi/servicedesk/4/attachTemporaryFile', (r) => {
		uploads++;
		return r.fulfill({ json: { temporaryAttachments: [{ temporaryAttachmentId: 'tmp' }] } });
	});
	await page.route('**/servicedeskapi/request/DEMO-1/attachment', (r) => {
		deliveries.push(r.request().postDataJSON());
		return r.fulfill({ json: {
			comment: { id: 'one', public: true }, attachments: { values: [{ filename: 'answer.txt' }] }
		} });
	});
	await start();
	await page.getByRole('button', { name: 'Reply to customer' }).click();
	const editor = page.getByRole('textbox', { name: 'Customer reply' });
	await editor.fill('Service restored');
	const picker = page.getByLabel('Request attachments');
	const file = { name: 'answer.txt', buffer: Buffer.from('ok'), mimeType: 'text/plain' };
	await picker.setInputFiles(file);
	await expect(editor).toHaveValue('Service restored');
	await expect(page.getByText(/Replies with files use plain text/)).toBeVisible();
	await editor.press('ControlOrMeta+a');
	await editor.press('ControlOrMeta+b');
	await expect(editor).toHaveValue('Service restored');
	await editor.press('ArrowRight');
	await editor.press('Shift+Enter');
	await page.keyboard.type('See attachment');
	await page.getByRole('button', { name: 'Internal note', exact: true }).click();
	await expect(page.getByRole('textbox', { name: 'Internal note' })).toHaveValue('');
	await page.getByRole('button', { name: 'Reply to customer' }).click();
	await expect(editor).toHaveValue('Service restored\nSee attachment');
	await page.getByRole('button', { name: 'Remove answer.txt' }).click();
	await expect(editor).toHaveAttribute('contenteditable', 'true');
	await expect(editor.locator('p')).toHaveText(['Service restored', 'See attachment']);
	await picker.setInputFiles(file);
	await expect(editor).toHaveValue('Service restored\nSee attachment');
	expect(uploads).toBe(0);
	await editor.press('Control+Enter');
	await expect(page.getByRole('textbox', { name: 'Internal note' })).toBeVisible();
	expect(uploads).toBe(1);
	expect(deliveries).toEqual([{ public: true, temporaryAttachmentIds: ['tmp'], additionalComment: { body: 'Service restored\nSee attachment' } }]);
	expect(api.posts).toEqual([]);
	expect(jira.writes).toEqual([]);
});

test('a draft formatted elsewhere cannot silently send with locally staged files', async ({ page }) => {
	const { api, jira, start } = await serviceDesk(page);
	await start();
	const reply = page.getByRole('button', { name: 'Reply to customer' });
	await reply.click();
	await page.getByLabel('Request attachments').setInputFiles({ name: 'answer.txt', buffer: Buffer.from('ok'), mimeType: 'text/plain' });
	await page.getByRole('button', { name: 'Internal note', exact: true }).click();
	await page.evaluate(() => {
		localStorage.setItem('jiro.drafts.["https://demo.atlassian.net","me"].DEMO-1:jsm:formatted', JSON.stringify({
			type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'New draft', marks: [{ type: 'bold' }] }] }]
		}));
	});
	await reply.click();
	const editor = page.getByRole('textbox', { name: 'Customer reply' });
	const send = page.getByRole('button', { name: 'Send reply' });
	await expect(send).toBeDisabled();
	await editor.press('Control+Enter');
	await expect(editor.locator('strong')).toHaveText('New draft');
	await page.getByRole('button', { name: 'Remove answer.txt' }).click();
	await expect(send).toBeEnabled();
	await expect(editor.locator('strong')).toHaveText('New draft');
	expect(api.posts).toEqual([]);
	expect(jira.writes).toEqual([]);
});

test('older plain and formatted customer drafts stay separate in a single composer', async ({ page }) => {
	const { api, start } = await serviceDesk(page);
	await start();
	await page.evaluate(() => {
		const prefix = 'jiro.drafts.["https://demo.atlassian.net","me"].DEMO-1:jsm:';
		localStorage.setItem(prefix + 'public', JSON.stringify('Other draft'));
		localStorage.setItem(prefix + 'formatted', JSON.stringify({
			type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'First draft', marks: [{ type: 'bold' }] }] }]
		}));
	});
	const change = page.getByRole('button', { name: 'Reply to customer' });
	const editor = page.getByRole('textbox', { name: 'Customer reply' });
	await change.click();
	await expect(editor.locator('strong')).toHaveText('First draft');
	await expect(page.getByText('Another unsent reply is saved separately.')).toBeVisible();
	await editor.fill('');
	await page.getByRole('button', { name: 'Resume other unsent reply' }).click();
	await expect(editor).toHaveText('Other draft');
	await editor.fill('Reviewed reply');
	await page.reload();
	await change.click();
	await expect(editor).toHaveText('Reviewed reply');
	await page.getByRole('button', { name: 'Send reply' }).click();
	await expect(page.getByRole('textbox', { name: 'Internal note' })).toBeVisible();
	await change.click();
	await expect(editor).toHaveText('');
	expect(api.posts).toEqual([{ public: true, body: 'Reviewed reply' }]);
});

test('a formatted customer reply survives reload and can be edited only with verified public visibility', async ({ page }) => {
	const { api, jira, start } = await serviceDesk(page);
	const issue = jira.issues[0];
	const author = { accountId: 'me', displayName: 'Agent' };
	const saved = { id: '471', author, created: new Date().toISOString(), jsdPublic: true, body: {} as any };
	const writes: string[] = [];
	let visible = true;
	await page.route('**/servicedeskapi/request/DEMO-1/comment/471', (r) => r.fulfill({ json: { id: '471', author, public: visible } }));
	await page.route(/\/api\/3\/issue\/DEMO-1\/comment(?:\/471)?$/, (r) => {
		const req = r.request();
		if (req.method() !== 'GET') {
			writes.push(req.method());
			saved.body = req.postDataJSON().body;
			if (req.method() === 'POST') issue.fields.comment.comments.push(saved);
			issue.fields.updated = new Date().toISOString();
		}
		return r.fulfill({ json: saved });
	});
	await start();
	const button = (name: string) => page.getByRole('button', { name, exact: true });
	const editor = page.locator('aside form [contenteditable=true]');
	await button('Reply to customer').click();
	await page.getByLabel('Customer reply').fill('Service restored');
	await expect(page.getByRole('button', { name: /Format reply|Plain text/ })).toHaveCount(0);
	await expect(editor).toContainText('Service restored');
	await editor.click();
	await page.keyboard.press('ControlOrMeta+a');
	await page.keyboard.press('ControlOrMeta+b');
	await expect(editor.locator('strong')).toHaveText('Service restored');
	await page.reload();
	await expect(page.getByLabel('Internal note', { exact: true })).toHaveValue('');
	await page.getByRole('button', { name: /^Reply to customer/ }).click();
	await expect(editor.locator('strong')).toHaveText('Service restored');
	await button('Send reply').click();
	await expect(button('Edit customer reply')).toHaveCount(1);
	expect(saved.body.content[0].content[0].marks).toEqual([{ type: 'strong' }]);
	await button('Edit customer reply').click();
	await editor.click();
	await page.keyboard.press('ArrowRight');
	await page.keyboard.press('End');
	await page.keyboard.type(' today');
	visible = false;
	await page.locator('aside article').getByRole('button', { name: 'Save', exact: true }).click();
	await expect(page.getByText(/visibility changed/)).toBeVisible();
	expect(writes).toEqual(['POST']);
	visible = true;
	await page.locator('aside article').getByRole('button', { name: 'Save', exact: true }).click();
	await expect(editor).toHaveCount(0);
	await page.reload();
	await expect(page.locator('aside article').filter({ hasText: 'Service restored today' })).toContainText('Visible to customers');
	expect(writes).toEqual(['POST', 'PUT']);
	expect(api.posts).toEqual([]);
	expect(jira.writes).toEqual([]);
});

test('opening a second composer cannot erase or resurrect a formatted reply from the first tab', async ({ page, context }) => {
	const { start } = await serviceDesk(page);
	await start();
	const other = await context.newPage();
	await serviceDesk(other);
	await other.goto(page.url());
	const reply = (p: Page) => p.getByRole('button', { name: /^Reply to customer/ });
	const editor = (p: Page) => p.locator('aside form [contenteditable=true]');
	await reply(other).click();
	await reply(page).click();
	await editor(page).fill('Unsaved response');
	await other.getByRole('button', { name: /^Internal note/ }).click();
	await reply(other).click();
	await expect(editor(other)).toHaveText('Unsaved response');
	await page.reload();
	await reply(page).click();
	await expect(editor(page)).toHaveText('Unsaved response');
	await editor(page).fill('');
	await other.getByRole('button', { name: /^Internal note/ }).click();
	await reply(other).click();
	await expect(editor(other)).toHaveText('');
	await page.reload();
	await reply(page).click();
	await expect(page.getByLabel('Customer reply')).toHaveText('');
});

test('staged files stay scoped to the request through preview, full view, closing and discarding', async ({ page }) => {
	const { api, jira } = await serviceDesk(page);
	await signIn(page);
	const preview = async () => {
		await page.locator('main [data-key="DEMO-1"]').hover();
		await page.keyboard.press('Space');
		await page.getByLabel('Request attachments').waitFor({ state: 'attached' });
	};
	const file = { name: 'unsent.txt', buffer: Buffer.from('local file'), mimeType: 'text/plain' };
	const remove = page.getByRole('button', { name: 'Remove unsent.txt' });
	await preview();
	await page.getByLabel('Request attachments').setInputFiles(file);
	await expect(remove).toBeVisible();
	await page.getByRole('button', { name: 'Close', exact: true }).click();
	await expect(remove).toHaveCount(0);
	await expect(page.getByText('Unsent files · DEMO-1')).toBeVisible();
	await preview();
	await expect(remove).toBeVisible();
	await page.getByRole('button', { name: 'Open full' }).click();
	await expect(page).toHaveURL(/\/mine\/DEMO-1$/);
	await expect(remove).toBeVisible();
	await page.getByRole('button', { name: 'Back to list' }).click();
	await page.getByText('Unsent files · DEMO-1').click();
	await expect(remove).toBeVisible();
	await page.getByRole('button', { name: 'Back to list' }).click();
	page.once('dialog', (d) => d.accept());
	await page.getByRole('button', { name: 'Discard unsent files for DEMO-1' }).click();
	await expect(page.getByText('Unsent files · DEMO-1')).toHaveCount(0);
	await preview();
	await expect(remove).toHaveCount(0);
	expect(api.posts).toHaveLength(0);
	expect(jira.writes).toHaveLength(0);
});

test('returning to an open request respects silent note revocation and preserves the chosen audience', async ({ page }) => {
	const { api, jira, start } = await serviceDesk(page);
	const comments = jira.issues[0].fields.comment.comments;
	comments[0].jsdPublic = false;
	await start();
	const article = page.locator('aside article').filter({ hasText: 'Looks good to me' });
	await expect(article).toContainText('Internal note');
	const customer = page.getByRole('textbox', { name: 'Customer reply' });
	await page.getByRole('button', { name: 'Reply to customer' }).click();
	await customer.fill('Unsent reply');
	comments.length = 0;
	const probe = page.waitForResponse(/\/api\/2\/mypermissions\?.*SERVICEDESK_AGENT/);
	await page.evaluate(() => window.dispatchEvent(new Event('focus')));
	await probe;
	await expect(article).toHaveCount(0);
	await expect(customer).toHaveText('Unsent reply', { timeout: 3000 });
	api.agent = false;
	await page.evaluate(() => window.dispatchEvent(new Event('online')));
	await expect(page.getByText('No agent access to this request.')).toBeVisible();
	api.agent = true;
	await page.getByRole('button', { name: 'Retry', exact: true }).click();
	await page.getByRole('button', { name: 'Reply to customer' }).click();
	await expect(customer).toHaveText('Unsent reply');
	expect(api.posts).toEqual([]);
	expect(jira.writes).toEqual([]);
});
