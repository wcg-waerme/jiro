import { expect, test } from '@playwright/test';
import { fakeJira, signIn } from './jira.ts';

test('a workflow with a mandatory comment submits only the explicit public reply in the transition', async ({ page }) => {
	await page.setViewportSize({ width: 382, height: 580 });
	const jira = await fakeJira(page);
	jira.issues[0].fields.project.projectTypeKey = 'service_desk';
	const messages: unknown[] = [];
	await page.route('**/api/2/mypermissions?**', (r) => r.fulfill({ json: { permissions: {
		ADD_COMMENTS: { havePermission: true }, SERVICEDESK_AGENT: { havePermission: true }
	} } }));
	await page.route(/\/servicedeskapi\/request\/DEMO-1(?:\/comment)?(?:\?.*)?$/, (r) => {
		if (r.request().method() !== 'GET') messages.push(r.request().postDataJSON());
		return r.fulfill({ json: r.request().url().endsWith('/DEMO-1')
			? { issueKey: 'DEMO-1', serviceDeskId: '4' } : { start: 0, isLastPage: true, values: [{ id: 'c1', public: true }] } });
	});
	const fields = {
		comment: { name: 'Justification', required: true, operations: ['add'], schema: { type: 'comments' } },
		customfield_501: { name: 'Cause', required: true, schema: { type: 'option-with-child' }, allowedValues: [
			{ id: '1', value: 'App', children: [{ id: '11', value: 'Sign in' }] },
			{ id: '2', value: 'Network', children: [{ id: '21', value: 'Timeout' }] }
		] },
		customfield_502: { name: 'Resolution details', required: true, schema: { type: 'string', custom: 'test:textarea' } }
	};
	await page.route('**/issue/DEMO-1/transitions?**', (r) => r.fulfill({ json: { transitions: [{ id: '3', hasScreen: true, fields }] } }));
	await signIn(page);
	await page.locator('main [data-key="DEMO-1"]').click();
	await expect(page.locator('aside [data-status-button]')).toContainText('Open');
	await page.keyboard.press('s');
	await page.getByRole('option', { name: /Done/ }).click();
	const form = page.getByRole('dialog', { name: 'Move DEMO-1 to Done' });
	const audience = form.getByLabel('Justification');
	const move = form.getByRole('button', { name: /^Move/ });
	await expect(move).toBeDisabled();
	await audience.selectOption('internal');
	await expect(form.getByRole('alert')).toContainText('Open Jira');
	await expect(form.getByRole('link', { name: 'Open in Jira' })).toHaveAttribute('href', /\/browse\/DEMO-1$/);
	await expect(move).toBeDisabled();
	await audience.selectOption('public');
	const cause = form.getByRole('combobox', { name: /^Cause( \*)?$/ });
	await cause.selectOption('1');
	const detail = form.getByLabel('Cause detail');
	await detail.selectOption('11');
	await cause.selectOption('2');
	await expect(detail).toHaveValue('');
	await detail.selectOption('21');
	await form.getByLabel('Resolution details').fill('Reconnected\nVerified');
	await form.getByLabel('Customer reply').fill('   ');
	await expect(move).toBeDisabled();
	expect(jira.writes).toEqual([]);
	await form.getByLabel('Customer reply').fill('The connection is back.');
	await move.click();
	await expect(page.locator('aside [data-status-button]')).toContainText('Done');
	await expect.poll(() => jira.writes.map((w) => w.body)).toEqual([{
		transition: { id: '3' },
		fields: { customfield_501: { id: '2', child: { id: '21' } }, customfield_502: 'Reconnected\nVerified' },
		update: { comment: [{ add: { body: 'The connection is back.' } }] }
	}]);
	expect(messages).toEqual([]);
});
