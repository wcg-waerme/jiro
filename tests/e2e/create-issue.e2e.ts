import { expect, test } from '@playwright/test';
import { fakeJira, signIn } from './jira.ts';

test('New issue stages files locally, retries only a refused upload and starts Create more empty', async ({ page }) => {
	const jira = await fakeJira(page);
	const sent: string[] = [];
	const sessions: (string | undefined)[] = [];
	await page.route('**/issue/*/attachments', (route) => {
		const req = route.request();
		const name = req.postDataBuffer()?.toString().match(/filename="([^"]+)"/)?.[1];
		sent.push(new URL(req.url()).pathname.split('/').at(-2) + '/' + name);
		sessions.push(req.headers()['x-jiro-session']);
		if (sent.length === 2) return route.fulfill({ status: 403, json: { errorMessages: ['Upload refused'] } });
		const file = { id: 'a' + sent.length, filename: name, mimeType: 'text/plain', created: new Date().toISOString(), size: 5 };
		jira.issues[0].fields.attachment.push(file as never);
		return route.fulfill({ json: [file] });
	});
	await signIn(page);
	await page.locator('main [data-key="DEMO-1"]').waitFor();
	await page.keyboard.press('c');
	const form = page.getByRole('dialog', { name: 'New issue' });
	await form.getByLabel('Title').fill('Review the files');
	await form.getByLabel('Create more').check();
	const editor = form.locator('.tiptap');
	await editor.click();
	await editor.evaluate((el) => {
		const clipboardData = new DataTransfer();
		clipboardData.items.add(new File(['preview'], 'table.png', { type: 'image/png' }));
		clipboardData.setData('text/html', '<table><tr><td><strong>Figures</strong></td></tr></table>');
		el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
	});
	await expect(editor.locator('td strong')).toHaveText('Figures');
	await expect(form.getByRole('button', { name: 'Remove table.png' })).toHaveCount(0);
	const chooser = page.waitForEvent('filechooser');
	await form.getByRole('button', { name: 'Attach files' }).click();
	await (await chooser).setFiles(['one.txt', 'remove.txt'].map((name) => ({ name, mimeType: 'text/plain', buffer: Buffer.from('abcde') })));
	await form.getByRole('button', { name: 'Remove remove.txt' }).click();
	await form.locator('.tiptap').evaluate((el) => {
		const clipboardData = new DataTransfer();
		clipboardData.items.add(new File(['abcde'], 'two.txt', { type: 'text/plain' }));
		el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
	});
	await expect(form.getByRole('button', { name: 'Remove two.txt' })).toBeVisible();
	const create = form.getByRole('button', { name: 'Create issue' });
	jira.refuse = { status: 400, body: { errorMessages: ['Fix the title'] } };
	await create.click();
	await expect(form.getByRole('alert')).toContainText('Fix the title');
	await expect(form.getByRole('button', { name: 'Remove one.txt' })).toBeVisible();
	expect(sent).toEqual([]);
	jira.refuse = null;
	await create.click();
	await expect(form.getByRole('alert')).toContainText('DEMO-6 created. two.txt');
	await expect(create).toHaveCount(0);
	expect(sent).toEqual(['DEMO-6/one.txt', 'DEMO-6/two.txt']);
	await form.getByRole('button', { name: 'Retry upload' }).click();
	await expect(form.getByRole('status')).toHaveText('DEMO-6 created');
	await expect(form.getByLabel('Title')).toHaveValue('');
	await expect(form).not.toContainText('.txt');
	expect(sent).toEqual(['DEMO-6/one.txt', 'DEMO-6/two.txt', 'DEMO-6/two.txt']);
	expect(sessions).toEqual(Array(3).fill(jira.sessionId));
	const writes = jira.writes.filter((w) => w.path === 'api/3/issue');
	expect(writes).toHaveLength(1);
	expect(JSON.stringify(writes[0].body)).not.toContain('.txt');
	await form.getByLabel('Title').fill('No files');
	await create.click();
	await expect(form.getByRole('status')).toHaveText('DEMO-7 created');
	expect(sent).toHaveLength(3);
});

test('New issue checks the live audience before uploading a dropped file', async ({ page }) => {
	const jira = await fakeJira(page);
	await page.route('**/issue/DEMO-6?fields=project', (route) => route.fulfill({ json: {
		key: 'DEMO-6', fields: { project: { key: 'DEMO', projectTypeKey: 'service_desk' } }
	} }));
	let uploads = 0;
	await page.route('**/issue/*/attachments', (route) => { uploads++; return route.fulfill({ json: [] }); });
	await signIn(page);
	await page.locator('main [data-key="DEMO-1"]').waitFor();
	await page.keyboard.press('c');
	const form = page.getByRole('dialog', { name: 'New issue' });
	await form.getByLabel('Title').fill('Service request');
	await form.getByLabel('Create more').check();
	await form.locator('.tiptap').evaluate((el) => {
		const dataTransfer = new DataTransfer();
		dataTransfer.items.add(new File(['sample'], 'note.txt', { type: 'text/plain' }));
		el.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }));
	});
	await expect(form.getByRole('button', { name: 'Remove note.txt' })).toBeVisible();
	await form.getByRole('button', { name: 'Create issue' }).click();
	await expect(form.getByRole('alert')).toContainText('audience');
	await form.getByRole('button', { name: 'Skip files' }).click();
	await expect(form.getByRole('status')).toHaveText('DEMO-6 created');
	expect(uploads).toBe(0);
	expect(jira.writes.filter((w) => w.path === 'api/3/issue')).toHaveLength(1);
});

test('New issue uses the last space opened and a later successful Create more in this login', async ({ page }) => {
	const jira = await fakeJira(page);
	jira.issues[2].key = 'OPS-3';
	jira.issues[2].fields.project = { key: 'OPS', name: 'Operations', projectTypeKey: 'software' };
	await page.route('**/createmeta/OPS/issuetypes**', (route) => route.fulfill({
		json: new URL(route.request().url()).pathname.endsWith('/issuetypes')
			? { issueTypes: [{ id: '201', name: 'Request' }] } : { fields: [] }
	}));
	await signIn(page);
	await page.locator('main [data-key="OPS-3"]').click();
	await expect(page.locator('aside [data-status-button]')).toBeVisible();
	await page.getByRole('button', { name: 'Back to list' }).click();
	await page.locator('main [data-key="DEMO-1"]').waitFor();
	// No active issue or keyboard cursor after a reload.
	await page.reload();
	await page.locator('main [data-key="DEMO-1"]').waitFor();
	await page.keyboard.press('c');
	const form = page.getByRole('dialog', { name: 'New issue' });
	await expect(form.getByRole('heading', { name: 'New issue' })).toBeVisible();
	await form.getByRole('button', { name: 'Space, Operations (OPS)' }).click();
	await page.getByRole('option', { name: 'Demo project (DEMO)' }).click();
	await expect(form.getByRole('button', { name: 'Assignee' }).locator('svg')).toBeVisible();
	await form.getByLabel('Create more').check();
	await form.getByLabel('Title').fill('Review fixes');
	const create = form.getByRole('button', { name: 'Create issue' });
	await expect(create).toHaveText('Create');
	await create.click();
	await expect(form.getByRole('status')).toContainText('DEMO-6 created');
	await form.getByRole('button', { name: 'Cancel' }).click();
	await expect(form).toHaveCount(0);
	await page.keyboard.press('c');
	await expect(form.getByRole('button', { name: 'Space, Demo project (DEMO)' })).toBeVisible();
	expect(await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('jiro.create.')))).toEqual([]);
});

test('More fields submits only supported, filled values for the active create screen', async ({ page }) => {
	const jira = await fakeJira(page);
	await page.route('**/createmeta/DEMO/issuetypes/100**', (route) => route.fulfill({ json: { fields: [
		{ fieldId: 'duedate', name: 'Due date', schema: { type: 'date' }, operations: ['set'] },
		{ fieldId: 'customfield_10', name: 'Estimate', schema: { type: 'number' } },
		{ fieldId: 'customfield_11', name: 'Notes', schema: { type: 'string', custom: 'jira:textarea' } },
		{ fieldId: 'customfield_12', name: 'Region', schema: { type: 'option-with-child' },
			allowedValues: [{ id: '10', value: 'North', children: [{ id: '11', value: 'Lake' }] }] },
		{ fieldId: 'customfield_13', name: 'Unused', schema: { type: 'string' } },
		{ fieldId: 'customfield_14', name: 'Managed', schema: { type: 'string' }, operations: ['add'] },
		{ fieldId: 'customfield_15', name: 'Team', schema: { type: 'team' } }
	] } }));
	await signIn(page);
	await page.locator('main [data-key="DEMO-1"]').waitFor();
	await page.keyboard.press('c');
	const form = page.getByRole('dialog', { name: 'New issue' });
	await form.getByLabel('Title').fill('Check payload');
	await form.getByText('More fields (5)').click();
	await expect(form.getByLabel('Managed')).toHaveCount(0);
	await form.getByLabel('Due date').fill('2027-01-03');
	await form.getByLabel('Estimate').fill('0');
	await form.getByLabel('Notes').fill('First\nSecond');
	await form.getByLabel('Region', { exact: true }).selectOption('10');
	await form.getByLabel('Region detail').selectOption('11');
	await form.getByText('More fields (5)').click();
	await form.getByRole('button', { name: 'Create issue' }).click();
	await expect.poll(() => jira.writes.find((w) => w.path === 'api/3/issue')?.body.fields).toEqual({
		project: { key: 'DEMO' }, issuetype: { id: '100' }, summary: 'Check payload', duedate: '2027-01-03', customfield_10: 0,
		customfield_11: { type: 'doc', version: 1, content: ['First', 'Second'].map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })) },
		customfield_12: { id: '10', child: { id: '11' } }
	});
});
