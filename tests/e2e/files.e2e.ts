import { expect, test, type Page } from '@playwright/test';
import { fakeJira, signIn } from './jira.ts';

const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"><rect width="640" height="480" fill="#ddd"/></svg>';
const picture = { contentType: 'image/svg+xml', body: svg };
const shot = { name: 'result.png', mimeType: 'image/png', buffer: Buffer.from('fake image') };

async function open(page: Page) {
	await signIn(page);
	await page.locator('main [data-key="DEMO-2"]').click();
	await page.locator('aside [data-image="before.png"]').waitFor();
}

test('copy the issue key and Jira link separately without changing the open issue', async ({ page }) => {
	await fakeJira(page);
	await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', {
		value: { writeText: async (value: string) => sessionStorage.setItem('testClipboard', value) }
	}));
	await open(page);
	const aside = page.locator('aside');
	await aside.getByRole('button', { name: 'Copy DEMO-2', exact: true }).click();
	await expect(aside.getByText('Issue key copied')).toBeAttached();
	expect(await page.evaluate(() => sessionStorage.getItem('testClipboard'))).toBe('DEMO-2');
	await aside.getByRole('button', { name: 'Copy link to DEMO-2' }).click();
	expect(await page.evaluate(() => sessionStorage.getItem('testClipboard'))).toBe('https://demo.atlassian.net/browse/DEMO-2');
	await expect(page).toHaveURL(/\/mine\/DEMO-2$/);
});

test('inline upload keeps the draft, blocks premature submission and reopens as one image in the viewer', async ({ page }) => {
	const jira = await fakeJira(page);
	const id = '0b22f244-d597-4fed-9fa3-e2f188e53010';
	const attachment = { id: 'a2', filename: shot.name, mimeType: shot.mimeType, created: new Date().toISOString(), size: shot.buffer.length };
	const gate = Promise.withResolvers<void>();
	await page.route('**/issue/DEMO-2/attachments', async (route) => {
		await gate.promise;
		jira.issues[1].fields.attachment.push(attachment as never);
		await route.fulfill({ json: [attachment] });
	});
	await page.route('**/attachment/**', (route) => {
		const media = route.request().url().endsWith('/a2') ? id : id.slice(0, -2) + (route.request().url().endsWith('/a1') ? '01' : '00');
		return route.fulfill({ ...picture, headers: { 'X-Jira-Location': 'https://media.invalid/file/' + media + '/binary' } });
	});
	await open(page);
	const form = page.locator('aside form');
	await form.locator('.tiptap').click();
	await page.keyboard.type('Here is the result');
	const choose = page.waitForEvent('filechooser');
	await form.getByRole('button', { name: 'Attach files' }).click();
	await (await choose).setFiles(shot);
	const submit = form.getByRole('button', { name: 'Comment', exact: true });
	await expect(submit).toBeDisabled();
	await form.locator('.tiptap').press('ControlOrMeta+Enter');
	expect(jira.writes.some((w) => w.path.endsWith('/comment'))).toBe(false);
	gate.resolve();
	await expect(form.locator('a.adf-image img')).toHaveAttribute('alt', shot.name);
	await expect(form).toContainText('Here is the result');
	await submit.click();
	await expect.poll(() => jira.writes.find((w) => w.path.endsWith('/comment'))?.body.body.content)
		.toContainEqual(expect.objectContaining({ type: 'mediaSingle', content: [expect.objectContaining({ attrs: expect.objectContaining({ id }) })] }));
	await page.reload();
	await page.locator('aside article a.adf-image').click();
	const viewer = page.getByRole('dialog', { name: shot.name });
	await expect(viewer).toContainText('3 / 3');
	await expect(viewer.getByRole('link', { name: 'Download' })).toHaveAttribute('href', /\/attachment\/content\/a2$/);
});

test('attaching to the issue leaves the editor alone, including after a refused upload', async ({ page }) => {
	const jira = await fakeJira(page);
	let refused = true;
	await page.route('**/issue/DEMO-2/attachments', (route) => refused
		? route.fulfill({ status: 403, json: { errorMessages: ['Uploads disabled'] } })
		: route.fulfill({ json: [{ id: 'a2', filename: shot.name, mimeType: shot.mimeType, created: new Date().toISOString(), size: shot.buffer.length }] }));
	await open(page);
	const form = page.locator('aside form');
	await form.locator('.tiptap').click();
	await page.keyboard.type('Still writing');
	const choose = page.waitForEvent('filechooser');
	await page.getByRole('button', { name: 'Attach to issue' }).click();
	await (await choose).setFiles(shot);
	await expect(page.getByRole('alert')).toContainText('Uploads disabled');
	refused = false;
	await page.locator('aside input[aria-label="Issue attachments"]').setInputFiles(shot);
	await expect(page.locator('aside a[data-image="result.png"]')).toBeVisible();
	await expect(form).toContainText('Still writing');
	await expect(form.locator('.adf-image')).toHaveCount(0);
	expect(jira.writes).toHaveLength(0);
});

test.describe('touch viewer', () => {
	test.use({ hasTouch: true, isMobile: true, viewport: { width: 382, height: 580 } });
	test('recover a failed image, swipe between files and swipe down to close', async ({ page }) => {
		await fakeJira(page);
		let failed = true;
		await page.route('**/attachment/**', (route) => failed && route.request().url().endsWith('/content/a0')
			? route.fulfill({ status: 404 }) : route.fulfill(picture));
		await open(page);
		await page.locator('aside [data-image="before.png"]').tap();
		const viewer = page.locator('dialog[open]');
		await expect(viewer.getByRole('alert')).toContainText('load this image');
		failed = false;
		await viewer.getByRole('button', { name: 'Retry' }).tap();
		await expect(viewer.getByRole('img', { name: 'before.png' })).toHaveCSS('opacity', '1');
		const touch = await page.context().newCDPSession(page);
		async function swipe(x: number, y: number) {
			await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 220, y: 240 }] });
			await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] });
			await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
		}
		await swipe(80, 240);
		await expect(viewer).toContainText('2 / 2');
		await swipe(220, 360);
		await expect(viewer).toHaveCount(0);
		await expect(page).toHaveURL(/\/mine\/DEMO-2$/);
	});
});
