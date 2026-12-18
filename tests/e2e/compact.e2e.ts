import { expect, test, type Page } from '@playwright/test';
import { fakeJira, signIn } from './jira.ts';

const row = (page: Page, n: number) => page.locator('main [data-key="DEMO-' + n + '"]');
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

test('pressing the leading edge of a group keeps the chevron under the mouse', async ({ page }) => {
	await fakeJira(page);
	await signIn(page);
	const group = page.getByRole('button', { name: /^Open 2/ });
	const icon = group.locator('svg').first();
	await expect(icon).toBeVisible();
	const pos = (await icon.boundingBox())!;
	await page.mouse.move(pos.x + 2, pos.y + 2);
	await page.mouse.down();
	expect(await group.evaluate((el) => getComputedStyle(el).scale)).toBe('none');
	await page.mouse.up();
	await expect(row(page, 1)).toHaveCount(0);
	await page.mouse.click(pos.x + 2, pos.y + 2);
	await expect(row(page, 1)).toBeVisible();
});

test('one visible issue clears its updates across filtered views and can be favorited', async ({ page }) => {
	const jira = await fakeJira(page);
	await signIn(page);
	await row(page, 1).click();
	await button(page, 'Add issue to Favorites').click();
	await expect(button(page, 'Remove issue from Favorites')).toBeVisible();
	await button(page, 'Back to list').click();
	const favorite = page.getByRole('region', { name: 'Favorites' }).getByRole('button', { name: /DEMO-1/ });
	await expect(favorite).toBeVisible();
	await row(page, 1).waitFor();
	jira.issues[0].fields.updated = new Date(Date.now() + 1000).toISOString();
	await button(page, 'Sync').click();
	const updated = page.getByRole('navigation', { name: 'Sidebar' }).getByLabel('1 unread', { exact: true });
	await expect(row(page, 1).getByTitle('Updated since you looked')).toBeVisible();
	await expect(updated.first()).toBeVisible();
	await favorite.click();
	await expect(page).toHaveURL(/DEMO-1$/);
	await expect(updated).toHaveCount(0);
	await button(page, 'Back to list').click();
	await expect(row(page, 1).getByTitle('Updated since you looked')).toHaveCount(0);
});

// Chromium does not expose installed display mode to Playwright. Switch only that condition
// in the live test stylesheet. Touch, width, height and aspect ratio remain real media queries.
async function install(page: Page) {
	await page.evaluate(() => {
		for (const sheet of document.styleSheets) {
			for (const rule of sheet.cssRules) {
				if (rule instanceof CSSMediaRule && rule.conditionText.includes('display-mode: standalone')) {
					rule.media.mediaText = rule.media.mediaText.replace('(display-mode: standalone)', '(display-mode: browser)');
				}
			}
		}
	});
}

test.describe('compact navigation', () => {
	test.use({ hasTouch: true, isMobile: true, viewport: { width: 382, height: 580 }, reducedMotion: 'reduce' });

	test('tabs use the lower side only in compact portrait, header actions clear the system area', async ({ page }) => {
		await fakeJira(page);
		await signIn(page);
		const tabs = page.getByRole('navigation', { name: 'Tabs' });
		await row(page, 1).waitFor();
		await expect(tabs).toHaveCSS('flex-direction', 'row');
		await install(page);
		await expect(tabs).toHaveCSS('flex-direction', 'column');
		expect((await tabs.boundingBox())!.y).toBeGreaterThan(580 * 0.4);
		const fits = async (target: ReturnType<typeof button>) => {
			await expect(target).toBeVisible();
			const rect = (await target.boundingBox())!;
			expect(rect.x + rect.width).toBeLessThanOrEqual(326);
			expect(rect.y).toBeGreaterThanOrEqual(8);
		};
		await fits(button(page, 'Display'));
		await button(page, 'New issue').tap();
		await fits(button(page, 'Create issue'));
		await button(page, 'Cancel').tap();
		await row(page, 1).tap();
		for (const label of ['Copy DEMO-1', 'Copy link to DEMO-1', 'Watch', 'Previous issue', 'Next issue']) await fits(button(page, label));
		await button(page, 'Next issue').tap();
		await expect(page).toHaveURL(/DEMO-2$/);
		await button(page, 'Previous issue').tap();
		await button(page, 'Back to list').tap();
		await button(page, 'Find in view').tap();
		const find = page.getByRole('searchbox', { name: 'Find in view' });
		await expect(find).toBeFocused();
		await find.fill('export');
		await expect(page.locator('main [data-key]')).toHaveCount(1);
		await find.press('Escape');
		await expect(row(page, 1)).toBeVisible();
		await button(page, 'Search').tap();
		const box = page.getByRole('searchbox', { name: 'Search Jira' });
		await box.fill('export');
		await box.press('Enter');
		await fits(button(page, 'Save search to Favorites'));
		expect((await box.boundingBox())!.width).toBeGreaterThan(80);
		await page.setViewportSize({ width: 390, height: 844 });
		await expect(tabs).toHaveCSS('flex-direction', 'row');
		await page.setViewportSize({ width: 860, height: 740 });
		await expect(tabs).toHaveCount(0);
		await expect(box).toHaveValue('export');
	});

	test('touch dragging the timeline and the drawer resizes both without opening a row', async ({ page }) => {
		const jira = await fakeJira(page);
		jira.gitlab = true;
		await signIn(page);
		await row(page, 1).waitFor();
		await install(page);
		const touch = await page.context().newCDPSession(page);
		async function drag(label: string, delta: number) {
			const splitter = page.getByRole('separator', { name: label });
			await expect(splitter).toBeVisible();
			const start = Number(await splitter.getAttribute('aria-valuenow'));
			const b = (await splitter.boundingBox())!;
			expect(b.width).toBeGreaterThanOrEqual(24);
			const x = b.x + b.width / 2, y = b.y + b.height / 2;
			await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
			await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + delta, y }] });
			await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
			await expect(splitter).toHaveAttribute('aria-valuenow', String(start + delta / 16));
		}
		await button(page, 'Display').tap();
		const menu = page.getByRole('dialog', { name: 'Display' });
		for (const name of ['Labels', 'Merge requests', 'Key', 'Type']) await menu.getByRole('button', { name, exact: true }).tap();
		await expect(row(page, 1).getByTitle('frontend')).toBeVisible();
		await expect(row(page, 1).locator('[data-mr]')).toBeVisible();
		await button(page, 'Timeline').tap();
		await expect(row(page, 2).getByText('DEMO-2', { exact: true })).toBeVisible();
		await expect(row(page, 2).getByTitle('Bug')).toBeVisible();
		await expect(row(page, 2).locator('[data-prop="priority"]')).toBeVisible();
		await expect(row(page, 2).locator('[data-prop="assignee"]')).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(page.getByRole('dialog')).toHaveCount(0);
		await drag('Resize timeline', 32);
		await expect(page.getByRole('combobox', { name: 'Timeline zoom' })).toBeVisible();
		await button(page, 'Menu').tap();
		await drag('Resize sidebar', -64);
		await expect(button(page, 'Quick find')).toBeVisible();
		await expect(page.getByRole('heading', { name: 'My issues' })).toBeVisible();
	});
});
