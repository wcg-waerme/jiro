import { expect, test, type Page } from '@playwright/test';
import { fakeJira } from './jira.ts';

const site = 'https://demo.atlassian.net';
const workspaceId = '00000000-0000-0000-0000-000000000002';
const id = 'customfield_14001';
const schema = { type: 'array', custom: 'com.atlassian.jira.plugins.cmdb:cmdb-object-cftype' };
const meta = { name: 'Equipment', operations: ['set'], required: false, schema };
const record = (objectId: string) => ({ id: workspaceId + ':' + objectId, workspaceId, objectId });
const item = { id: '89', workspaceId, key: 'IT-89', label: 'Conference screen', type: 'Monitor', schemaId: '4' };
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Issue objects' });

async function setup(page: Page, empty = false, write = true) {
	const jira = await fakeJira(page);
	const issue = jira.issues[0];
	const state = {
		values: (empty ? null : [record('88')]) as ReturnType<typeof record>[] | null,
		writes: [] as unknown[], pause: undefined as Promise<void> | undefined, editable: true, ignore: false, reads: 0
	};
	await page.route('**/api/oauth', route => {
		const request = route.request();
		if (request.method() === 'POST') return route.fulfill({ json: { url: '/login?oauth=finish' } });
		if (request.headers()['x-jiro-session'] !== jira.sessionId) return route.fulfill({ json: { site } });
		return route.fulfill({ json: { site, features: { assets: true, issueWrites: write, renew: false } } });
	});
	await page.route('**/api/oauth/finish', route => route.fulfill({ json: {
		user: { id: 'me', name: 'Egor Tester' }, sessionId: jira.sessionId, site, kind: 'cloud', oauth: true
	} }));
	await page.route('**/api/team-views', route => route.fulfill({ json: [] }));
	await page.route('**/api/assets', route => route.fulfill({ json: { items: [item] } }));
	await page.route('**/api/jira/*/api/3/issue/**', async route => {
		const request = route.request();
		const url = new URL(request.url());
		if (request.method() === 'PUT' && url.pathname.endsWith('/' + issue.id)) {
			expect(request.headers()['x-jiro-session']).toBe(jira.sessionId);
			const body = request.postDataJSON();
			state.writes.push(body);
			if (state.pause) await state.pause;
			if (!state.ignore) state.values = body.update[id][0].set;
			return route.fulfill({ status: 204 });
		}
		if (!url.pathname.endsWith('/' + issue.key) || request.method() !== 'GET') return route.fallback();
		const fields = url.searchParams.get('fields');
		if (fields === id) {
			state.reads++;
			return route.fulfill({ json: {
				key: issue.key, id: issue.id, fields: { [id]: state.values },
				...(url.searchParams.get('expand') === 'editmeta' && { editmeta: { fields: state.editable ? { [id]: meta } : {} } })
			} });
		}
		if (fields === '*all') return route.fulfill({ json: {
			...issue, fields: { ...issue.fields, [id]: state.values }, schema: { [id]: schema }, names: { [id]: meta.name }
		} });
		return route.fallback();
	});
	await page.goto('/login');
	await page.getByRole('button', { name: 'Continue with Atlassian' }).click();
	await expect(page.getByRole('heading', { name: 'My issues' })).toBeVisible();
	await page.locator('main [data-key="DEMO-1"]').click();
	await expect(page.getByRole('group', { name: 'Linked objects' })).toBeVisible();
	return state;
}

async function select(page: Page, empty = false) {
	await page.getByRole('button', { name: empty ? 'Link object' : 'Edit objects', exact: true }).click();
	const modal = dialog(page);
	await expect(modal.getByRole('button', { name: 'Save changes' })).toBeDisabled();
	await modal.getByRole('button', { name: /Conference screen/ }).click();
	return modal.getByRole('button', { name: 'Save changes' });
}

test('linking an object uses the native field, keeps existing links and verifies the result', async ({ page }) => {
	const state = await setup(page);
	expect(state.reads).toBe(0);
	const save = await select(page);
	await dialog(page).getByRole('button', { name: 'Unlink object #88' }).click();
	await dialog(page).getByRole('button', { name: 'Undo unlink of object #88' }).click();
	expect(state.writes).toEqual([]);
	await save.click();
	await expect(dialog(page)).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Object #89' })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Object #88' })).toBeVisible();
	expect(state.writes).toEqual([{ update: { [id]: [{ set: [record('88'), record('89')] }] } }]);
	expect(state.reads).toBe(3);
});

test('an empty object field is discoverable and a silent failure is not retried', async ({ page }) => {
	const state = await setup(page, true);
	state.ignore = true;
	await (await select(page, true)).click();
	await expect(dialog(page).getByRole('alert')).toContainText('Could not confirm');
	expect(state.writes).toEqual([{ update: { [id]: [{ set: [record('89')] }] } }]);
	await expect(dialog(page).getByRole('button', { name: 'Save changes' })).toHaveCount(0);
});

test('concurrent edits and revoked edit permissions both stop the write', async ({ page }) => {
	const state = await setup(page);
	const first = await select(page);
	state.values = [record('88'), record('90')];
	await first.click();
	await expect(dialog(page).getByRole('alert')).toContainText('changed');
	await dialog(page).getByRole('button', { name: 'Close' }).click();
	await expect(page.getByRole('button', { name: 'Object #90' })).toBeVisible();
	const second = await select(page);
	state.editable = false;
	await second.click();
	await expect(dialog(page).getByRole('alert')).toContainText('changed');
	await dialog(page).getByRole('button', { name: 'Close' }).click();
	await page.getByRole('button', { name: 'Edit objects', exact: true }).click();
	await expect(dialog(page).getByRole('status')).toContainText('No object fields');
	await expect(dialog(page).getByRole('searchbox')).toHaveCount(0);
	expect(state.writes).toEqual([]);
});

test('a read-only installation keeps object navigation without any editor or metadata requests', async ({ page }) => {
	const state = await setup(page, false, false);
	await expect(page.getByRole('button', { name: 'Object #88' })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Edit objects' })).toHaveCount(0);
	expect(state.reads).toBe(0);
	expect(state.writes).toEqual([]);
});

test.describe('Object links on a phone', () => {
	test.use({ viewport: { width: 382, height: 580 }, isMobile: true, hasTouch: true });

	test('unlink can be cancelled and clearing the last optional link requires saving', async ({ page }) => {
		const state = await setup(page);
		const edit = page.getByRole('button', { name: 'Edit objects' });
		const modal = dialog(page);
		const unlink = modal.getByRole('button', { name: 'Unlink object #88' });
		await edit.tap();
		await unlink.tap();
		await modal.getByRole('button', { name: 'Cancel' }).tap();
		await expect(modal).toHaveCount(0);
		expect(state.writes).toEqual([]);
		await edit.tap();
		await unlink.tap();
		const save = modal.getByRole('button', { name: 'Save changes' });
		await expect(save).toBeInViewport();
		await save.tap();
		await expect(page.getByRole('button', { name: 'Link object', exact: true })).toBeVisible();
		expect(state.writes).toEqual([{ update: { [id]: [{ set: [] }] } }]);
	});
});

test('a suspended object write warns on return and never repeats the update', async ({ page }) => {
	const state = await setup(page);
	const waiting = Promise.withResolvers<void>();
	state.pause = waiting.promise;
	try {
		await (await select(page)).click();
		await expect.poll(() => state.writes.length).toBe(1);
		await page.evaluate(() => {
			Object.defineProperty(document, 'hidden', { value: true, configurable: true });
			document.dispatchEvent(new Event('visibilitychange'));
		});
		await expect(dialog(page)).not.toContainText('Conference screen');
	} finally { waiting.resolve(); }
	await page.evaluate(() => {
		Reflect.deleteProperty(document, 'hidden');
		document.dispatchEvent(new Event('visibilitychange'));
	});
	await expect(dialog(page).getByRole('alert')).toContainText('Could not confirm');
	await dialog(page).getByRole('button', { name: 'Close', exact: true }).click();
	await page.getByRole('button', { name: 'Edit objects', exact: true }).click();
	await expect(dialog(page).getByRole('button', { name: 'Unlink object #89' })).toBeVisible();
	expect(state.writes).toHaveLength(1);
});
