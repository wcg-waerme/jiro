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

	test('a committed swipe releases the picker for the very next tap', async ({ page }) => {
		await fakeJira(page);
		await signIn(page);
		await install(page);
		await row(page, 1).tap();
		const issue = page.locator('aside');
		const field = (name: string) => issue.locator('[data-edit="' + name + '"]:visible').first();
		await field('priority').waitFor();
		const next = (await field('assignee').boundingBox())!;
		await field('priority').tap();
		const sheet = page.getByRole('dialog', { name: /Priority/ }).locator('.sheet');
		const top = (await sheet.boundingBox())!.y + 10;
		// Native scrolling and snap momentum matter here. A locator.tap would auto-wait for the modal.
		const driver = await page.context().newCDPSession(page);
		const swipe = async (distance: number) => {
			await driver.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 120, y: top }] });
			for (let n = 1; n <= 5; n++) await driver.send('Input.dispatchTouchEvent', {
				type: 'touchMove', touchPoints: [{ x: 120, y: top + n * distance / 5 }]
			});
			await driver.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
		};
		await swipe(120);
		await page.touchscreen.tap(next.x + 12, next.y + 10);
		await expect(page.getByRole('dialog', { name: /Assign/ })).toBeVisible({ timeout: 1500 });
		await expect(sheet).toHaveCount(0);
	});

	test('tabs use the lower side in compact portrait, header actions clear the system area', async ({ page }) => {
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
			expect(rect.x + rect.width).toBeLessThanOrEqual(Math.ceil(382 * .82));
			expect(rect.y).toBeGreaterThanOrEqual(8);
		};
		for (const label of ['Find in view', 'Display', 'Filter', 'Menu', 'Inbox', 'Quick find', 'New issue']) {
			const rect = (await button(page, label).boundingBox())!;
			expect(rect.x).toBeGreaterThanOrEqual(382 * .82);
			expect(rect.x + rect.width).toBeLessThanOrEqual(382);
			expect(rect.height).toBeGreaterThanOrEqual(44);
		}
		await button(page, 'Menu').tap();
		const panel = page.getByRole('navigation', { name: 'Sidebar' });
		await expect(panel.getByText('Reported by me')).toBeVisible();
		await expect(page.getByRole('dialog')).toHaveCount(0);
		await expect(page.locator('main')).toHaveCount(0);
		await panel.getByRole('button', { name: 'My issues' }).tap();
		await expect(panel).toHaveCount(0);
		await button(page, 'Display').tap();
		const display = page.getByRole('dialog', { name: 'Display' });
		await display.getByRole('button', { name: 'Filter', exact: true }).tap();
		await expect(display).toHaveCount(0);
		await expect(page.getByRole('option', { name: 'Rules' })).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(page.getByRole('dialog')).toHaveCount(0);
		await button(page, 'New issue').tap();
		await fits(button(page, 'Create issue'));
		await button(page, 'Cancel').tap();
		await row(page, 1).tap();
		for (const label of ['Copy DEMO-1', 'Copy link to DEMO-1']) await fits(button(page, label));
		for (const label of ['Watch', 'Previous issue', 'Next issue']) {
			const action = tabs.getByRole('button', { name: label, exact: true });
			await expect(action).toBeVisible();
			expect((await action.boundingBox())!.height).toBeGreaterThanOrEqual(44);
		}
		expect(await button(page, 'Copy DEMO-1').evaluate((b) => b.scrollWidth <= b.clientWidth)).toBe(true);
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
		await button(page, 'Quick find').tap();
		const palette = page.getByRole('dialog', { name: 'Quick find' });
		await palette.getByRole('textbox').fill('export');
		await fits(palette);
		expect((await palette.boundingBox())!.y).toBeGreaterThanOrEqual(16);
		await button(page, 'Search Jira').tap();
		const box = page.getByRole('searchbox', { name: 'Search Jira' });
		await expect(box).toHaveValue('export');
		await fits(button(page, 'Save search to Favorites'));
		expect((await box.boundingBox())!.width).toBeGreaterThan(80);
		await page.setViewportSize({ width: 390, height: 844 });
		await expect(tabs).toHaveCSS('flex-direction', 'row');
		await page.setViewportSize({ width: 860, height: 740 });
		await expect(tabs).toHaveCount(0);
		await expect(box).toHaveValue('export');
	});

	test('the full menu is the root and a held favorite leaves the side actions usable', async ({ page }) => {
		await page.setViewportSize({ width: 466, height: 678 });
		const jira = await fakeJira(page);
		jira.filters = [{ id: '81', name: 'Exports', jql: 'project = DEMO' }];
		jira.favoriteFilters.add('81');
		await page.clock.setFixedTime(new Date('2026-12-05T12:00:00Z'));
		await signIn(page);
		await row(page, 1).waitFor();
		await install(page);
		await expect(button(page, 'Quick find')).toBeVisible();
		const side = page.getByRole('navigation', { name: 'Sidebar' });
		await row(page, 1).focus();
		await page.keyboard.press('x');
		const bulk = page.getByRole('toolbar', { name: 'Selected issues' });
		await expect(bulk).toContainText('1 selected');
		await button(page, 'Menu').tap();
		await expect(bulk).toHaveCount(0);
		const favorite = side.getByRole('region', { name: 'Favorites' }).getByRole('button', { name: 'Exports' });
		await expect(favorite).toHaveCSS('user-select', 'none');
		const rect = (await favorite.boundingBox())!;
		const driver = await page.context().newCDPSession(page);
		await driver.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: rect.x + 42, y: rect.y + rect.height / 2 }] });
		const actions = page.getByRole('dialog', { name: /Exports/ });
		await expect(actions.locator('.head')).toHaveCSS('user-select', 'none');
		await driver.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
		await actions.getByRole('button', { name: 'Inbox', exact: true }).tap();
		await expect(page.getByRole('dialog')).toHaveCount(0);
		const inbox = page.locator('#inbox');
		await expect(inbox.getByRole('heading', { name: 'Inbox', exact: true })).toBeVisible();
		for (const size of [{ width: 466, height: 678 }, { width: 951, height: 669 }]) {
			await page.setViewportSize(size);
			await expect(page.getByRole('group', { name: 'Inbox controls' })).toBeVisible();
			expect(await inbox.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
			await button(page, 'Inbox display').tap();
			await expect(page.getByRole('dialog', { name: 'Inbox display' })).toBeVisible();
			await page.keyboard.press('Escape');
			await expect(page.getByRole('dialog')).toHaveCount(0);
			await button(page, 'Find in Inbox').tap();
			await expect(inbox.getByRole('searchbox')).toBeFocused();
			await button(page, 'Close find').tap();
		}
		await page.setViewportSize({ width: 466, height: 678 });
		await page.goBack();
		await expect(side).toBeVisible();
		await expect(page).toHaveURL(/\/menu$/);
		await side.getByRole('button', { name: 'My issues' }).tap();
		await expect(row(page, 1)).toHaveAttribute('aria-pressed', 'false');
		await row(page, 1).tap();
		await expect(button(page, 'Back to list')).toBeVisible();
		await page.goBack();
		await expect(row(page, 1)).toBeVisible();
		await page.goBack();
		await expect(side).toBeVisible();
		await button(page, 'Menu').tap();
		await expect(page).toHaveURL(/\/menu$/);
		await page.reload();
		// In dev the app injects its stylesheet during hydration. Reapply the display-mode override afterwards.
		await page.getByRole('navigation', { name: 'Tabs' }).waitFor();
		await install(page);
		await expect(side).toBeVisible();
		await expect(page.locator('main')).toHaveCount(0);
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
		for (const name of ['Labels', 'Merge requests', 'Key', 'Type', 'Assignee']) await menu.getByRole('button', { name, exact: true }).tap();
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
		await page.setViewportSize({ width: 390, height: 844 });
		await button(page, 'Menu').tap();
		await drag('Resize sidebar', -64);
		await expect(button(page, 'Quick find')).toBeVisible();
		await expect(page.getByRole('heading', { name: 'My issues' })).toBeVisible();
	});

	test('wide standalone keeps the system edge clear, actions usable and the split adjustable', async ({ page }) => {
		await page.setViewportSize({ width: 951, height: 669 });
		await fakeJira(page);
		await signIn(page);
		await install(page);
		const tabs = page.getByRole('navigation', { name: 'Tabs' });
		await expect(tabs).toBeVisible();
		const region = await tabs.boundingBox();
		expect(region!.y).toBeGreaterThan(669 * .4);
		expect(region!.x).toBeGreaterThan(870);
		await button(page, 'Menu').tap();
		await expect(page.getByRole('navigation', { name: 'Sidebar' })).toHaveCount(0);
		await button(page, 'Filter').tap();
		await button(page, 'Display').tap();
		await expect(page.getByRole('dialog', { name: 'Display' })).toBeVisible();
		await button(page, 'Quick find').tap();
		await button(page, 'Search Jira').tap();
		const input = page.getByRole('searchbox', { name: 'Search Jira' });
		await expect(input).toBeFocused();
		const top = (await input.boundingBox())!.y;
		expect(top).toBeLessThan(80);
		await input.fill('export');
		await input.press('Enter');
		await expect(button(page, 'Save search to Favorites')).toBeVisible();
		expect((await input.boundingBox())!.y).toBe(top);
		await page.goBack();
		await expect(page.getByRole('heading', { name: 'My issues' })).toBeVisible();
		await row(page, 1).tap();
		await expect(page.getByRole('separator', { name: 'Resize issue list' })).toBeVisible();
		await button(page, 'Back to list').tap();
		await page.setViewportSize({ width: 1024, height: 768 });
		await expect(tabs).toHaveCount(0);
		await expect(page.getByRole('navigation', { name: 'Sidebar' })).toBeVisible();
	});

	test('a pending view save survives a trip to Menu without redirecting the user', async ({ page }) => {
		const jira = await fakeJira(page);
		const waiting = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		await page.route('**/api/2/filter', async (route) => {
			waiting.resolve();
			await release.promise;
			await route.fallback();
		});
		await signIn(page);
		await install(page);
		await button(page, 'Display').tap();
		const name = page.getByPlaceholder('Save as view…');
		await name.fill('Team work');
		await button(page, 'Save').tap();
		try {
			await waiting.promise;
			await page.keyboard.press('Escape');
			await button(page, 'Menu').tap();
			await button(page, 'Reported by me').tap();
			await button(page, 'Display').tap();
			await name.fill('Another view');
			await expect(button(page, 'Save')).toBeDisabled();
		} finally {
			release.resolve();
		}
		await expect(button(page, 'Save')).toBeEnabled();
		await page.keyboard.press('Escape');
		await expect(page.getByRole('heading', { name: 'Reported by me' })).toBeVisible();
		expect(jira.writes.filter((w) => w.path === 'api/2/filter')).toHaveLength(1);
	});

	test('a horizontal swipe inside Display leaves the underlying list in place', async ({ page }) => {
		await fakeJira(page);
		await signIn(page);
		await install(page);
		await button(page, 'Display').tap();
		const display = page.getByRole('dialog', { name: 'Display' });
		await display.getByRole('button', { name: 'List', exact: true }).evaluate((target) => {
			const finger = (clientX: number) => new Touch({ target, identifier: 1, clientX, clientY: 105 });
			target.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: [finger(40)] }));
			target.dispatchEvent(new TouchEvent('touchend', { bubbles: true, changedTouches: [finger(180)] }));
		});
		await page.keyboard.press('Escape');
		await expect(display).toHaveCount(0);
		await expect(row(page, 1)).toBeVisible();
	});

	test('touch outside Find dismisses the keyboard before opening an issue, a swipe returns', async ({ page }) => {
		await fakeJira(page);
		await signIn(page);
		await install(page);
		await button(page, 'Find in view').tap();
		await expect(page.getByRole('searchbox', { name: 'Find in view' })).toBeFocused();
		await row(page, 1).tap();
		await expect(page.getByRole('heading', { name: 'My issues' })).toBeVisible();
		await expect(button(page, 'Find in view')).toBeVisible();
		await row(page, 1).tap();
		await expect(button(page, 'Back to list')).toBeVisible();
		const touch = await page.context().newCDPSession(page);
		await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 45, y: 207 }] });
		await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 200, y: 212 }] });
		await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
		await expect(page.getByRole('heading', { name: 'My issues' })).toBeVisible();
	});
});

test('an open issue clears the source view and reconnects even when the list is unchanged', async ({ page }) => {
	const jira = await fakeJira(page);
	jira.filters = [{ id: '7', name: 'Team work', jql: 'project = DEMO' }];
	await signIn(page);
	const sidebar = page.getByRole('navigation', { name: 'Sidebar' });
	const view = sidebar.getByRole('button', { name: 'Team work' });
	await view.click();
	await expect(view).toHaveAttribute('aria-current', 'page');
	await row(page, 1).click();
	const title = page.locator('aside textarea').first();
	await title.waitFor();
	await expect(sidebar.locator('[aria-current]')).toHaveCount(0);
	jira.issues[0].fields.summary = 'Recovered from Jira';
	await page.evaluate(() => window.dispatchEvent(new Event('online')));
	await expect(title).toHaveValue('Recovered from Jira');
	await button(page, 'Back to list').click();
	await expect(view).toHaveAttribute('aria-current', 'page');
});
