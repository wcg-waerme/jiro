import { expect, test } from '@playwright/test';
import { fakeJira, signIn } from './jira.ts';

test.use({ viewport: { width: 382, height: 580 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });

test('wide touch Create more keeps title focus during the request and a stable action row above the keyboard', async ({ page }) => {
	await page.setViewportSize({ width: 860, height: 740 });
	const jira = await fakeJira(page);
	const release = Promise.withResolvers<void>();
	await page.route('**/api/3/issue', async (route) => {
		await release.promise;
		await route.fallback();
	});
	await signIn(page);
	await page.locator('main [data-key="DEMO-1"]').waitFor();
	await page.keyboard.press('c');
	const form = page.getByRole('dialog', { name: 'New issue' });
	const title = form.getByLabel('Title');
	await title.fill('First request');
	await form.getByLabel('Create more').tap();
	await form.locator('.tiptap').tap();
	await page.keyboard.type('Keep this');
	await expect(form.getByRole('group', { name: 'Formatting', exact: true })).toBeVisible();
	await page.evaluate(() => {
		Object.defineProperties(visualViewport!, { offsetTop: { value: 32 }, height: { value: 310 } });
		visualViewport!.dispatchEvent(new Event('resize'));
	});
	const create = form.getByRole('button', { name: 'Create issue' });
	const before = (await create.boundingBox())!;
	expect(before.y).toBeGreaterThanOrEqual(32);
	expect(before.y + before.height).toBeLessThan((await title.boundingBox())!.y);
	try {
		await create.tap();
		await expect(form.getByRole('button', { name: 'Creating…' })).toBeVisible();
		await expect(title).toBeFocused();
		await expect(title).toHaveValue('First request');
	} finally {
		release.resolve();
	}
	await expect(form.getByRole('status')).toContainText('DEMO-6 created');
	await expect(title).toBeFocused();
	await expect(title).toHaveValue('');
	expect((await create.boundingBox())!.y).toBe(before.y);
	expect(jira.writes.filter((w) => w.path === 'api/3/issue')).toHaveLength(1);
});

test('New issue keeps its actions clear of screen edges and posts the space and type picked by touch', async ({ page }) => {
	const jira = await fakeJira(page);
	await page.route('**/createmeta/OPS/issuetypes**', (route) => route.fulfill({
		json: new URL(route.request().url()).pathname.endsWith('/issuetypes')
			? { issueTypes: [{ id: '201', name: 'Request' }, { id: '202', name: 'Incident' }] }
			: { fields: [] }
	}));
	await signIn(page);
	await page.locator('main [data-key="DEMO-1"]').waitFor();
	await page.getByRole('button', { name: 'New issue', exact: true }).tap();
	const form = page.getByRole('dialog', { name: 'New issue' });
	await form.getByLabel('Title').fill('Restore access');
	const bar = form.getByRole('group', { name: 'Formatting', exact: true });
	await expect(bar).toHaveCount(0);
	await form.getByRole('button', { name: /^Space,/ }).tap();
	const spaces = page.getByRole('dialog', { name: 'Space…' });
	await spaces.getByRole('option', { name: 'Operations (OPS)' }).tap();
	await expect(spaces).toBeHidden();
	await form.getByRole('button', { name: 'Type, Request' }).tap();
	const types = page.getByRole('dialog', { name: 'Type…' });
	await types.getByRole('option', { name: 'Incident' }).tap();
	await expect(types).toBeHidden();
	const editor = form.locator('.tiptap');
	await editor.tap();
	await expect(bar).toBeVisible();
	await bar.getByRole('button', { name: 'Checklist' }).tap();
	await page.keyboard.type('First');
	await page.keyboard.press('Enter');
	await page.keyboard.type('Second');
	const lines = await editor.locator('li[data-type="taskItem"]').evaluateAll((items) => items.map((item) => {
		const box = item.querySelector('input')!.getBoundingClientRect();
		const line = item.querySelector('p')!.getBoundingClientRect();
		return { top: line.top, offset: Math.abs(box.top + box.height / 2 - line.top - line.height / 2) };
	}));
	expect(lines).toHaveLength(2);
	expect(lines[1].top - lines[0].top).toBeLessThanOrEqual(34);
	expect(lines.every((line) => line.offset < 1)).toBe(true);
	await form.getByLabel('Title').tap();
	await expect(bar).toHaveCount(0);
	// Simulate the visual viewport panning above a keyboard independently of the layout viewport.
	await page.evaluate(() => {
		document.documentElement.style.setProperty('--action-inset-right', '64px');
		document.documentElement.style.setProperty('--action-inset-top', '8px');
		Object.defineProperties(visualViewport!, { offsetTop: { value: 60 }, height: { value: 300 } });
		visualViewport!.dispatchEvent(new Event('resize'));
	});
	const send = form.getByRole('button', { name: 'Create issue' });
	for (const button of [send, form.getByRole('button', { name: 'Space, Operations (OPS)' }), form.getByRole('button', { name: 'Type, Incident' })]) {
		const box = (await button.boundingBox())!;
		expect(box.y).toBeGreaterThanOrEqual(68);
		expect(box.x + box.width).toBeLessThanOrEqual(382 - 64);
	}
	await send.tap();
	await expect.poll(() => jira.writes.at(-1)?.body.fields).toMatchObject({
		project: { key: 'OPS' }, issuetype: { id: '202' }, summary: 'Restore access', description: { content: [{ type: 'taskList' }] }
	});
});
