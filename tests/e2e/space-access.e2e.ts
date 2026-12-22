import { expect, test, type Page } from '@playwright/test';
import { fakeJira, signIn } from './jira.ts';

test('Space access confirms role membership, shows browse grants and separates team-managed access', async ({ page }) => {
	await fakeJira(page);
	const role = { name: 'Developers', id: 12, roleConfigurable: true };
	const changes: unknown[] = [];
	let group = false;
	await page.route('**/api/jira/*/api/3/**', (route) => {
		const req = route.request();
		const url = new URL(req.url());
		const path = url.pathname.split('/api/3/')[1];
		const json = (body: unknown) => route.fulfill({ json: body });
		if (path === 'project/DEMO') return json({ id: '42', key: 'DEMO', style: 'classic', projectTypeKey: 'software' });
		if (path === 'project/OPS') return json({ id: '61', key: 'OPS', style: 'next-gen', projectTypeKey: 'software' });
		if (path === 'mypermissions') return json({ permissions: { ADMINISTER_PROJECTS: { havePermission: url.searchParams.get('projectId') === '42' } } });
		if (path === 'project/42/permissionscheme') return json({
			name: 'Engineering', permissions: [{ permission: 'BROWSE_PROJECTS', holder: { type: 'projectRole', parameter: '12' } }]
		});
		if (path === 'project/42/roledetails') return json([role]);
		if (path === 'groups/picker') return json({ groups: [{ groupId: 'gid-ops', name: 'Operations group' }] });
		if (path !== 'project/42/role/12') return route.fallback();
		if (req.method() === 'POST') {
			changes.push(req.postDataJSON());
			group = true;
			return json({});
		}
		if (req.method() === 'DELETE') {
			changes.push(url.searchParams.get('groupId'));
			group = false;
			return route.fulfill({ status: 204 });
		}
		return json({ ...role, actors: [
			{ actorUser: { accountId: 'ann' }, displayName: 'Ann Lee' },
			...(group ? [{ actorGroup: { groupId: 'gid-ops', displayName: 'Operations group' } }] : [])
		] });
	});
	await signIn(page);
	await page.getByRole('navigation', { name: 'Sidebar' }).getByRole('button', { name: 'demo', exact: true }).click();
	await page.getByRole('button', { name: 'Personal settings', exact: true }).click();
	const menu = page.getByRole('dialog', { name: 'Personal settings' });
	const button = (name: string | RegExp) => menu.getByRole('button', { name });
	await button('Spaces').click();
	await menu.getByText('Browse access · Engineering').click();
	await expect(menu.getByText('Role · Developers')).toBeVisible();
	await expect(button('Remove Ann Lee')).toBeVisible();
	await button('Add person or group').click();
	await menu.getByLabel('Find people or groups').fill('Operations');
	await button(/Operations group/).click();
	expect(changes).toEqual([]);
	await button('Add to role').click();
	await button('Remove Operations group').click();
	expect(changes).toEqual([{ groupId: ['gid-ops'] }]);
	await button('Remove from role').click();
	await expect(menu.getByRole('status')).toContainText('no longer in Developers');
	await expect(button('Remove Ann Lee')).toBeVisible();
	expect(changes).toEqual([{ groupId: ['gid-ops'] }, 'gid-ops']);
	await menu.getByLabel('Space', { exact: true }).selectOption('p-OPS');
	await expect(menu.getByText('Team-managed', { exact: true })).toBeVisible();
	await expect(menu.getByRole('link', { name: 'Access in Jira' })).toHaveAttribute('href', 'https://demo.atlassian.net/jira/software/projects/OPS/settings/access');
	await expect(button('Add person or group')).toHaveCount(0);
});

async function securityFixture(page: Page) {
	const jira = await fakeJira(page);
	const level = { id: '19', name: 'Review team' };
	const state = { allowed: true, loseAccess: false, writes: [] as unknown[] };
	let current: typeof level | null = null;
	await page.route('**/api/jira/*/api/3/**', (route) => {
		const req = route.request();
		const url = new URL(req.url());
		const path = url.pathname.split('/api/3/')[1];
		const json = (body: unknown) => route.fulfill({ json: body });
		if (path === 'mypermissions') return json({ permissions: {
			EDIT_ISSUES: { havePermission: true }, SET_ISSUE_SECURITY: { havePermission: state.allowed }
		} });
		if (path === 'issue/DEMO-1/editmeta') return json({ fields: {
			security: { operations: ['set'], required: false, allowedValues: [level] }
		} });
		if (path !== 'issue/DEMO-1') return route.fallback();
		if (req.method() === 'PUT') {
			const change = req.postDataJSON();
			state.writes.push(change);
			current = change.fields.security ? level : null;
			return route.fulfill({ status: 204 });
		}
		if (!url.searchParams.get('fields')?.includes('security')) return route.fallback();
		if (state.loseAccess && current) return route.fulfill({ status: 404, json: {} });
		return json({ id: jira.issues[0].id, key: 'DEMO-1', fields: { project: { key: 'DEMO' }, security: current } });
	});
	await signIn(page);
	await page.locator('main [data-key="DEMO-1"]').click();
	const button = page.getByRole('button', { name: /^Issue security ·/ });
	const menu = page.getByRole('dialog', { name: 'Issue security' });
	return { state, button, menu, action: (name: string) => menu.getByRole('button', { name }).click() };
}

test('Issue security confirms, sets and clears a Jira level on a narrow screen', async ({ page }) => {
	await page.setViewportSize({ width: 466, height: 678 });
	const { state, button, menu, action } = await securityFixture(page);
	await button.click();
	await action('Review team');
	expect(state.writes).toEqual([]);
	await action('Set level');
	await expect(menu).toHaveCount(0);
	await expect(button).toContainText('Review team');
	await button.click();
	await action('Clear security level');
	await action('Clear level');
	await expect(menu).toHaveCount(0);
	await expect(button).toContainText('Check access');
	expect(state.writes).toEqual([{ fields: { security: { id: '19' } } }, { fields: { security: null } }]);
});

test('Issue security blocks a stale permission and closes a newly inaccessible issue', async ({ page }) => {
	const { state, button, menu, action } = await securityFixture(page);
	await button.click();
	await action('Review team');
	state.allowed = false;
	await action('Set level');
	await expect(menu.getByRole('alert')).toContainText('permissions changed');
	expect(state.writes).toEqual([]);
	await page.keyboard.press('Escape');
	await expect(button).toBeFocused();
	state.allowed = state.loseAccess = true;
	await button.click();
	await action('Review team');
	await action('Set level');
	await expect(button).toHaveCount(0);
	await expect(page.getByRole('heading', { name: 'My issues' })).toBeVisible();
	expect(state.writes).toHaveLength(1);
});
