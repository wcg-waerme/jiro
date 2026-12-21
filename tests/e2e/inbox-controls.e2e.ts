import { expect, test, type Page } from '@playwright/test';
import { fakeJira, signIn } from './jira.ts';

async function openInbox(page: Page) {
	await page.clock.setFixedTime(new Date('2026-12-05T12:00:00Z'));
	const jira = await fakeJira(page);
	const issue = jira.issues[1];
	issue.fields.updated = '2026-12-05T12:02:00Z';
	// A later comment should not mask an earlier mention by someone else.
	Object.assign(issue.fields.comment, { comments: [
		{ id: 'm', created: '2026-12-05T12:01:00Z', author: { accountId: 'alex', displayName: 'Alex Blue' }, body: '[~me] Check totals' },
		{ id: 'c', created: issue.fields.updated, author: { accountId: 'ann', displayName: 'Ann Lee' }, body: 'Ready to ship' }
	] });
	await signIn(page);
	const bell = page.getByRole('button', { name: 'Inbox', exact: true });
	await bell.click();
	const inbox = page.locator('#inbox');
	const row = inbox.locator('[data-key="DEMO-2"]');
	await expect(row).toContainText('Ready to ship');
	const button = (name: string) => inbox.getByRole('button', { name, exact: true });
	const filter = inbox.getByRole('combobox', { name: 'Inbox filter' });
	return { jira, inbox, row, button, filter, bell };
}

test('Inbox filters and find match earlier activity, with keyboard navigation and read actions', async ({ page }) => {
	const { jira, inbox, row, button, filter, bell } = await openInbox(page);
	await button('Priority').click();
	await expect(row).toContainText('Alex Blue mentioned you');
	await button('Other').click();
	await expect(row).toContainText('Ready to ship');
	await filter.selectOption('mention');
	await expect(row).toContainText('Check totals');
	await filter.selectOption('');
	await page.keyboard.press('Meta+f');
	const find = inbox.getByRole('searchbox', { name: 'Find in Inbox' });
	await expect(find).toBeFocused();
	await find.fill('blue EXPORT demo-2');
	await expect(row).toContainText('Check totals');
	await find.press('ArrowDown');
	await expect(row).toBeFocused();
	await page.keyboard.press('u');
	await expect(button('Mark DEMO-2 unread')).toBeVisible();
	await page.keyboard.press('u');
	await expect(button('Mark DEMO-2 read')).toBeVisible();
	await page.keyboard.press('Alt+u');
	await expect(button('Mark DEMO-2 read')).toHaveCount(0);
	await page.keyboard.press('Escape');
	await expect(find).toHaveCount(0);
	await expect(button('Find in Inbox')).toBeFocused();
	await button('Mark DEMO-1 unread').click();
	await inbox.getByRole('checkbox', { name: 'Show unreads only' }).check();
	const result = inbox.locator('[data-key]');
	await expect(result).toHaveCount(1);
	await expect(result).toHaveAttribute('data-key', 'DEMO-1');
	await result.press('Enter');
	await expect(page).toHaveURL(/DEMO-1$/);
	await page.getByRole('button', { name: 'Back to list' }).click();
	await expect(inbox.getByRole('checkbox', { name: 'Show unreads only' })).toBeChecked();
	await expect(result).toHaveCount(0);
	await button('Clear filters').click();
	await expect(button('Mark DEMO-1 unread')).toBeVisible();
	expect(jira.writes).toEqual([]);
});

test('Inbox display controls sync badge scope and row properties without changing issues', async ({ page }) => {
	const { jira, inbox, button, row, bell } = await openInbox(page);
	await expect(bell.getByTitle('2 unread')).toBeVisible();
	await button('Inbox display').click();
	const display = page.getByRole('dialog', { name: 'Inbox display' });
	await display.getByRole('combobox', { name: 'Badge count' }).selectOption('priority');
	await expect(bell.getByTitle('1 unread')).toBeVisible();
	await display.getByRole('combobox', { name: 'Group unreads by' }).selectOption('space');
	await display.getByRole('checkbox', { name: 'Show unread first' }).check();
	await display.getByRole('button', { name: 'Preview' }).click();
	await display.getByRole('button', { name: 'Comments' }).click();
	await expect(bell.getByTitle('2 unread')).toBeVisible();
	await expect(display.getByRole('status')).toContainText('Display options and manual unread marks sync');
	await page.keyboard.press('Escape');
	await expect(display).toHaveCount(0);
	await expect(inbox.getByRole('heading', { name: 'Unread · Demo project' })).toBeVisible();
	await expect(row).not.toContainText('Ready to ship');
	await expect(row).toContainText('Export report as CSV');
	await page.reload();
	await expect(inbox.getByRole('heading', { name: 'Unread · Demo project' })).toBeVisible();
	await expect(row).toContainText('Export report as CSV');
	await expect(row).not.toContainText('Ready to ship');
	expect(jira.settingsWrites.length).toBeGreaterThan(0);
	expect(jira.writes).toEqual([]);
});

test('Inbox snooze and dismiss survive a reload, support restore and retain failed changes', async ({ page }) => {
	const { jira, inbox, row, button, filter, bell } = await openInbox(page);
	const act = async (name: string) => {
		await button('Inbox actions for DEMO-2').click();
		await page.getByRole('listbox').getByRole('option', { name }).click();
	};
	await act('Snooze for 1 hour');
	await expect(row).toHaveCount(0);
	await expect(bell.getByTitle('2 unread')).toHaveCount(0);
	jira.favoritePreferences.set('demo.atlassian.net', '[[""],["Today","p-DEMO"]]');
	await page.reload();
	await expect(page.getByRole('region', { name: 'Favorites' }).getByRole('button', { name: 'Today' })).toBeVisible();
	await filter.selectOption('Snoozed');
	await expect(row).toContainText('Snoozed until');
	await act('Unsnooze');
	await expect(row).toHaveCount(0);
	await filter.selectOption('');
	await expect(bell.getByTitle('2 unread')).toBeVisible();
	jira.refuse = { status: 403, body: {} };
	await act('Dismiss');
	await expect(inbox.getByRole('alert')).toContainText('403');
	await expect(row).toBeVisible();
	jira.refuse = null;
	await act('Dismiss');
	await expect(row).toHaveCount(0);
	await page.reload();
	await filter.selectOption('Dismissed');
	await expect(row).toContainText('Ready to ship');
	await act('Restore');
	await expect(row).toHaveCount(0);
	await filter.selectOption('');
	await expect(row).toBeVisible();
	expect(jira.writes.map((w) => w.path)).toEqual(Array(4).fill('api/3/mypreferences'));
});

test.describe('Inbox touch controls', () => {
	test.use({ hasTouch: true, isMobile: true, viewport: { width: 382, height: 580 }, reducedMotion: 'reduce' });

	test('Inbox stays on the page with accessible actions as the display changes', async ({ page }) => {
		const { inbox, row, button } = await openInbox(page);
		for (const viewport of [{ width: 382, height: 580 }, { width: 951, height: 669 }]) {
			await page.setViewportSize(viewport);
			await expect(inbox.getByRole('heading', { name: 'Inbox', exact: true })).toBeVisible();
			await expect(page.getByRole('dialog')).toHaveCount(0);
			expect(await inbox.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
			await button('Find in Inbox').tap();
			const find = inbox.getByRole('searchbox', { name: 'Find in Inbox' });
			await find.fill('Export');
			await expect(row).toBeVisible();
			await row.tap();
			await expect(find).not.toBeFocused();
			await expect(row).toBeVisible();
			await button('Close find').tap();
			await button('Inbox actions for DEMO-2').tap();
			await expect(page.getByRole('listbox').getByRole('option', { name: 'Dismiss', exact: true })).toBeVisible();
			await page.keyboard.press('Escape');
			await expect(page.getByRole('dialog')).toHaveCount(0);
		}
		await row.tap();
		await expect(page).toHaveURL(/DEMO-2$/);
		await page.getByRole('button', { name: 'Next issue' }).tap();
		await expect(page).toHaveURL(/DEMO-1$/);
		await page.getByRole('button', { name: 'Back to list' }).tap();
		await expect(inbox).toBeVisible();
	});
});
