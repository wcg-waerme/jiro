import { expect, test, type Page } from '@playwright/test';
import { fakeJira } from './jira.ts';

const site = 'https://demo.atlassian.net';
const prefix = 'ari:cloud:townsquare:00000000-0000-0000-0000-000000000001:';
const goalType = 'ari:cloud:goal:00000000-0000-0000-0000-000000000001:goal-type/activation/';
const goal = { kind: 'goal', id: prefix + 'goal/1', key: 'G-1', label: 'Reliability' };
const project = { kind: 'project', id: prefix + 'project/2', key: 'P-2', label: 'Redesign' };
const linked = { ...project, id: prefix + 'project/3', key: 'P-3', label: 'Monitoring' };
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const planning = (page: Page) => page.locator('[data-issue-scroll="planning"]');

async function workspace(page: Page, write = true) {
	const jira = await fakeJira(page);
	const data = {
		types: [{ id: goalType + '1', name: 'Objective' }, { id: goalType + '2', name: 'Outcome' }],
		status: 200, actions: [] as object[], linked: false, waiting: Promise.resolve()
	};
	const features = { planning: true, write, assets: true, renew: false };
	await page.route('**/api/oauth', route => route.fulfill({ json: route.request().method() === 'GET' ? { site, features } : { url: '/login?oauth=finish' } }));
	await page.route('**/api/oauth/finish', route => route.fulfill({ json: {
		user: { id: 'me', name: 'Egor Tester' }, sessionId: jira.sessionId, site, kind: 'cloud', oauth: true
	} }));
	await page.route('**/api/team-views', route => route.fulfill({ json: [] }));
	let saved: typeof project | undefined;
	await page.route('**/api/planning', route => {
		const { kind, id, section, relatedGoal, relatedProject, cursor } = route.request().postDataJSON();
		if (section === 'goalTypes') return route.fulfill({ json: { types: data.types } });
		if (section) return route.fulfill({ json: { notes: [] } });
		if (relatedProject) return route.fulfill({ json: { items: data.linked ? [goal] : [] } });
		if (relatedGoal) return route.fulfill({ json: { items: kind === 'goal' ? [] : data.linked ? [linked, project] : [linked] } });
		if (id) return route.fulfill({ json: { items: [saved?.id === id ? saved : kind === 'goal' ? goal : project] } });
		if (kind === 'goal') return route.fulfill({ json: { items: [goal] } });
		return route.fulfill({ json: cursor ? { items: [project] } : { items: [linked], next: 'more' } });
	});
	await page.route('**/api/planning/actions', async route => {
		const request = route.request();
		expect(request.method()).toBe('POST');
		expect(request.headers()['x-jiro-session']).toBe(jira.sessionId);
		const input = request.postDataJSON();
		data.actions.push(input);
		await data.waiting;
		if (data.status !== 200) return route.fulfill({ status: data.status, json: {} });
		if (input.action === 'link') {
			data.linked = true;
			return route.fulfill({ json: { item: goal } });
		}
		const base = input.kind === 'goal' ? goal : project;
		saved = { ...base, ...saved, id: input.id ?? base.id + '0', label: input.name, ...(input.targetDate && { targetDate: input.targetDate }) };
		return route.fulfill({ json: { item: saved } });
	});
	await page.goto('/login');
	await button(page, 'Continue with Atlassian').click();
	await expect(page.getByRole('heading', { name: 'My issues' })).toBeVisible();
	return data;
}

test('new goal requires a supported type and a trimmed name, then edits use the refreshed original values', async ({ page }) => {
	const data = await workspace(page);
	await button(page, 'Goals').click();
	await button(page, 'New goal').click();
	const dialog = page.getByRole('dialog');
	const name = dialog.getByRole('textbox', { name: 'Name' });
	await expect(name).toBeFocused();
	await name.fill('  Availability  ');
	await expect(button(page, 'Create goal')).toBeDisabled();
	await dialog.getByRole('combobox', { name: 'Goal type' }).selectOption({ label: 'Outcome' });
	await dialog.getByLabel('Target date').fill('2027-01-31');
	await button(page, 'Create goal').click();
	await expect(planning(page).getByRole('heading', { name: 'Availability' })).toBeVisible();
	expect(data.actions).toEqual([{ action: 'create', kind: 'goal', name: 'Availability', goalType: data.types[1].id, targetDate: '2027-01-31' }]);
	await button(page, 'Edit goal').click();
	await expect(name).toHaveValue('Availability');
	await expect(button(page, 'Save changes')).toBeDisabled();
	await dialog.getByLabel('Target date').fill('');
	await expect(button(page, 'Save changes')).toBeDisabled();
	await dialog.getByLabel('Target date').fill('2027-02-28');
	await button(page, 'Save changes').click();
	await expect(planning(page).getByText('Feb 28, 2027')).toBeVisible();
	expect(data.actions[1]).toEqual({
		action: 'edit', kind: 'goal', id: goal.id + '0', name: 'Availability', previousName: 'Availability',
		targetDate: '2027-02-28', previousDate: '2027-01-31'
	});
});

test('missing goal types block creation, a single type is automatic and an unknown outcome cannot be resubmitted', async ({ page }) => {
	const data = await workspace(page);
	const [type] = data.types;
	data.types = [];
	await button(page, 'Goals').click();
	const create = button(page, 'New goal');
	await create.click();
	const dialog = page.getByRole('dialog');
	await expect(dialog.getByRole('alert')).toContainText('No goal types');
	await dialog.getByRole('textbox', { name: 'Name' }).fill('Unavailable');
	await expect(button(page, 'Create goal')).toBeDisabled();
	await page.keyboard.press('Escape');
	await expect(create).toBeFocused();
	data.types = [type];
	data.status = 502;
	const hold = Promise.withResolvers<void>();
	data.waiting = hold.promise;
	await create.click();
	await dialog.getByRole('textbox', { name: 'Name' }).fill('Availability');
	await expect(dialog.getByRole('combobox')).toHaveCount(0);
	try {
		await button(page, 'Create goal').click();
		await expect.poll(() => data.actions.length).toBe(1);
		await page.keyboard.press('Escape');
		await expect(dialog).toBeVisible();
		await dialog.locator('form').evaluate(form => (form as HTMLFormElement).requestSubmit());
	} finally { hold.resolve(); }
	await expect(dialog.getByRole('alert')).toContainText('Couldn’t confirm');
	await expect(dialog.getByRole('textbox', { name: 'Name' })).toHaveValue('Availability');
	await expect(button(page, 'Create goal')).toBeDisabled();
	expect(data.actions).toEqual([{ action: 'create', kind: 'goal', name: 'Availability', goalType: type.id }]);
});

test('project creation keeps a denied draft and project editing only offers a rename', async ({ page }) => {
	const data = await workspace(page);
	await button(page, 'Projects').click();
	await button(page, 'New project').click();
	const dialog = page.getByRole('dialog');
	await dialog.getByRole('textbox', { name: 'Name' }).fill('Delivery');
	await dialog.getByLabel('Target date').fill('2027-04-15');
	data.status = 403;
	await button(page, 'Create project').click();
	await expect(dialog.getByRole('alert')).toContainText('permission');
	await expect(dialog.getByRole('textbox', { name: 'Name' })).toHaveValue('Delivery');
	data.status = 200;
	await button(page, 'Create project').click();
	await expect(planning(page).getByRole('heading', { name: 'Delivery' })).toBeVisible();
	await button(page, 'Edit project').click();
	await expect(dialog.getByLabel('Target date')).toHaveCount(0);
	await dialog.getByRole('textbox', { name: 'Name' }).fill('Rollout');
	await button(page, 'Save changes').click();
	await expect(planning(page).getByRole('heading', { name: 'Rollout' })).toBeVisible();
	expect(data.actions[2]).toEqual({
		action: 'edit', kind: 'project', id: project.id + '0', name: 'Rollout', previousName: 'Delivery', previousDate: '2027-04-15'
	});
});

test('a read-only planning session exposes no write actions', async ({ page }) => {
	const data = await workspace(page, false);
	await button(page, 'Goals').click();
	await expect(planning(page).getByText(goal.label)).toBeVisible();
	await expect(button(page, 'New goal')).toHaveCount(0);
	await planning(page).getByText(goal.label).click();
	await expect(planning(page).getByText(linked.label)).toBeVisible();
	await expect(button(page, 'Edit goal')).toHaveCount(0);
	await expect(button(page, 'Link project')).toHaveCount(0);
	expect(data.actions).toEqual([]);
});

test('linking searches the paged project directory, excludes direct links and reads the new relationship back', async ({ page }) => {
	const data = await workspace(page);
	await button(page, 'Goals').click();
	await planning(page).getByText(goal.label).click();
	await expect(planning(page).getByText(linked.label)).toBeVisible();
	await page.setViewportSize({ width: 382, height: 580 });
	await button(page, 'Link project').click();
	const dialog = page.getByRole('dialog', { name: 'Link project' });
	await expect(dialog.getByRole('radio', { name: /Monitoring/ })).toBeDisabled();
	await dialog.getByRole('searchbox').fill('P-2');
	await dialog.getByRole('button', { name: 'Load more projects' }).click();
	await dialog.getByRole('radio', { name: /Redesign/ }).check();
	const submit = dialog.getByRole('button', { name: 'Link project' });
	await expect(submit).toBeInViewport();
	await submit.click();
	await expect(planning(page).getByRole('button', { name: /Redesign.*Direct/ })).toBeVisible();
	expect(data.actions).toEqual([{ action: 'link', goal: goal.id, project: project.id }]);
});

test('linking from the project opens the goal that confirms the relationship', async ({ page }) => {
	const data = await workspace(page);
	await button(page, 'Projects').click();
	await button(page, 'Load more projects').click();
	await planning(page).getByText(project.label).click();
	await button(page, 'Link goal').click();
	const dialog = page.getByRole('dialog', { name: 'Link goal' });
	await dialog.getByRole('radio', { name: /Reliability/ }).check();
	await dialog.getByRole('button', { name: 'Link goal' }).click();
	await expect(planning(page).getByRole('heading', { name: goal.label })).toBeVisible();
	await expect(planning(page).getByRole('button', { name: /Redesign.*Direct/ })).toBeVisible();
	expect(data.actions).toEqual([{ action: 'link', goal: goal.id, project: project.id }]);
});

test('linking rechecks permissions and forgets the previous selection on return', async ({ page }) => {
	const data = await workspace(page);
	await button(page, 'Projects').click();
	await button(page, 'Load more projects').click();
	await planning(page).getByText(project.label).click();
	await button(page, 'Link goal').click();
	const dialog = page.getByRole('dialog', { name: 'Link goal' });
	await dialog.getByRole('radio', { name: /Reliability/ }).check();
	const submit = dialog.getByRole('button', { name: 'Link goal' });
	await expect(submit).toBeEnabled();
	let reads = 0;
	await page.route('**/api/planning', route => {
		const { kind, id, section, relatedProject } = route.request().postDataJSON();
		if (kind !== 'goal' || id || section || relatedProject) return route.fallback();
		reads++;
		return route.fulfill({ json: { items: [] } });
	});
	await page.evaluate(() => {
		Object.defineProperty(document, 'hidden', { value: true, configurable: true });
		document.dispatchEvent(new Event('visibilitychange'));
	});
	await expect(dialog.getByText(/Reliability/)).toHaveCount(0);
	await expect(submit).toBeDisabled();
	await page.evaluate(() => {
		Reflect.deleteProperty(document, 'hidden');
		document.dispatchEvent(new Event('visibilitychange'));
	});
	await expect.poll(() => reads).toBeGreaterThan(0);
	await expect(dialog.getByRole('radio')).toHaveCount(0);
	await expect(submit).toBeDisabled();
	expect(data.actions).toEqual([]);
});
