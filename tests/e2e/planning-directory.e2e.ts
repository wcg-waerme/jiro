import { expect, test, type Page } from '@playwright/test';
import { fakeJira, signIn } from './jira.ts';

const goal = 'ari:cloud:townsquare:00000000-0000-0000-0000-000000000001:goal/11111111-2222-3333-4444-555555555555';
const project = { id: goal.replace(':goal/', ':project/'), key: 'DES-5', name: 'Redesign' };
const fields = { customfield_13548: [{ id: goal }], customfield_13549: project };
const sidebar = (page: Page, name: string) => page.getByRole('navigation', { name: 'Sidebar' }).getByRole('button', { name, exact: true });
const planning = (page: Page) => page.locator('[data-issue-scroll="planning"]');
const tab = (page: Page, name: string) => page.getByRole('button', { name, exact: true, pressed: false });

async function planningJira(page: Page) {
	const jira = await fakeJira(page);
	Object.assign(jira.issues[0].fields, fields);
	Object.assign(jira.issues[1].fields, fields);
	Object.assign(jira.issues[2].fields, { customfield_13548: fields.customfield_13548 });
	Object.assign(jira.issues[3].fields, { customfield_13548: [{ name: '11111111' }] });
	await page.route('**/api/2/field', route => {
		if (route.request().headers()['x-jiro-catalog']) return route.fallback();
		return route.fulfill({ json: [
			{ id: 'customfield_13548', name: 'Ziele', schema: { custom: 'com.atlassian.jira.plugin.system.customfieldtypes:goals' } },
			{ id: 'customfield_13549', name: 'Atlassian Project' }
		] });
	});
	const searches: string[] = [];
	await page.route('**/api/2/search/jql', route => {
		const { jql, maxResults } = route.request().postDataJSON();
		if (!jql.startsWith('cf[')) return route.fallback();
		searches.push(jql);
		expect(maxResults).toBe(50);
		const issues = jira.issues.slice(0, jql.startsWith('cf[13548]') ? 4 : 2);
		return route.fulfill({ json: { issues, isLast: true } });
	});
	return { jira, searches };
}

test('Jira directories connect a goal to shared projects and return from an issue to the project', async ({ page }) => {
	const { jira, searches } = await planningJira(page);
	await signIn(page);
	expect(searches).toEqual([]);
	await expect(sidebar(page, 'Workspace')).toHaveAttribute('aria-expanded', 'true');
	await sidebar(page, 'Projects').click();
	await expect(page).toHaveURL(/\/projects(?:[?#]|$)/);
	await expect(page.getByRole('heading', { name: 'Projects', exact: true })).toBeVisible();
	await expect(planning(page).getByRole('button', { name: /Redesign/ })).toContainText('0 of 2 loaded issues done');
	await expect(planning(page).getByText('Demo project')).toHaveCount(0);
	await sidebar(page, 'Goals').click();
	await expect(page).toHaveURL(/\/goals(?:[?#]|$)/);
	await expect(page.getByText('From Jira issues')).toBeVisible();
	const row = planning(page).getByRole('button', { name: /11111111/ });
	await expect(row).toContainText('0 of 3 loaded issues done');
	await row.click();
	await expect(page.getByRole('heading', { name: '11111111' })).toBeVisible();
	await tab(page, 'Issues').click();
	const issue = (key: string) => planning(page).getByText(key, { exact: true });
	await expect(issue('DEMO-3')).toBeVisible();
	await expect(issue('DEMO-4')).toHaveCount(0);
	await page.getByRole('button', { name: 'Filter', exact: true }).click();
	await page.getByRole('combobox', { name: 'Project', exact: true }).selectOption({ label: 'Redesign' });
	await page.keyboard.press('Escape');
	await expect(issue('DEMO-3')).toHaveCount(0);
	await expect(issue('DEMO-2')).toBeVisible();
	await tab(page, 'Overview').click();
	await planning(page).getByRole('button', { name: /Redesign.*Shared issues/ }).click();
	await expect(page.getByRole('heading', { name: 'Redesign', exact: true })).toBeVisible();
	await page.getByRole('region', { name: 'Linked issues' }).getByRole('button').click();
	await expect(issue('DEMO-3')).toHaveCount(0);
	await issue('DEMO-2').click();
	await expect(page.getByRole('button', { name: 'Copy DEMO-2', exact: true })).toBeVisible();
	await page.goBack();
	await expect(page.getByRole('button', { name: 'Copy DEMO-2', exact: true })).toHaveCount(0);
	await expect(issue('DEMO-2')).toBeVisible();
	expect(searches.some(jql => jql.startsWith('cf[13549] = "DES-5"'))).toBe(true);
	expect(jira.writes).toEqual([]);
});

test('a denied Jira continuation withdraws previously loaded rows until a fresh read', async ({ page }) => {
	const { jira } = await planningJira(page);
	const reads: string[] = [];
	await page.route('**/api/2/search/jql', route => {
		const { jql, nextPageToken } = route.request().postDataJSON();
		if (!jql.startsWith('cf[13549]')) return route.fallback();
		reads.push(nextPageToken ?? 'first');
		if (nextPageToken) return route.fulfill({ status: 403, json: {} });
		return route.fulfill({ json: { issues: [jira.issues[0]], nextPageToken: 'more' } });
	});
	await signIn(page);
	await sidebar(page, 'Projects').click();
	const row = planning(page).getByRole('button', { name: /Redesign/ });
	await expect(row).toBeVisible();
	expect(reads).toEqual(['first']);
	await page.getByRole('button', { name: 'Load more issues' }).click();
	await expect(planning(page).getByText(/Couldn’t load issues/)).toBeVisible();
	await expect(row).toHaveCount(0);
	expect(reads).toEqual(['first', 'more']);
	await planning(page).getByRole('button', { name: 'Retry' }).click();
	await expect(row).toBeVisible();
	expect(reads).toEqual(['first', 'more', 'first']);
	expect(jira.writes).toEqual([]);
});

test('opening a directory entry includes the same project in every matching Jira field', async ({ page }) => {
	const { jira } = await planningJira(page);
	delete (jira.issues[1].fields as Record<string, unknown>).customfield_13549;
	Object.assign(jira.issues[1].fields, { customfield_13550: project });
	await page.route('**/api/2/field', route => route.request().headers()['x-jiro-catalog'] ? route.fallback() :
		route.fulfill({ json: [13549, 13550].map(n => ({ id: 'customfield_' + n, name: 'Atlassian Project' })) }));
	await signIn(page);
	await sidebar(page, 'Projects').click();
	const entry = planning(page).getByRole('button', { name: /Redesign/ });
	await expect(entry).toContainText('0 of 2 loaded issues done');
	await entry.click();
	await tab(page, 'Issues').click();
	await expect(planning(page).getByText('DEMO-1')).toBeVisible();
	await expect(planning(page).getByText('DEMO-2')).toBeVisible();
});

test.describe('Planning on a phone', () => {
	test.use({ viewport: { width: 382, height: 580 }, isMobile: true, hasTouch: true, contextOptions: { reducedMotion: 'reduce' } });

	test('open a project from a ticket, find its linked issue and return to the ticket', async ({ page }) => {
		const { jira } = await planningJira(page);
		await signIn(page);
		await page.locator('main [data-key="DEMO-1"]').tap();
		await page.getByRole('button', { name: 'Project Redesign' }).tap();
		await page.getByRole('button', { name: 'Open project', exact: true }).tap();
		await expect(page.getByRole('heading', { name: 'Redesign', exact: true })).toBeInViewport();
		await tab(page, 'Issues').tap();
		await page.getByRole('button', { name: 'Find in Issues' }).tap();
		const input = page.getByRole('searchbox', { name: 'Find in Issues' });
		await expect(input).toBeFocused();
		await input.fill('CSV');
		await expect(planning(page).getByText('DEMO-2', { exact: true })).toBeInViewport();
		await expect(planning(page).getByText('DEMO-1', { exact: true })).toHaveCount(0);
		expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
		await page.getByRole('button', { name: 'Close find' }).tap();
		await page.getByRole('button', { name: 'Back', exact: true }).tap();
		await expect(page.getByRole('button', { name: 'Copy DEMO-1', exact: true })).toBeVisible();
		expect(jira.writes).toEqual([]);
	});
});

async function oauth(page: Page, sessionId?: string) {
	const site = 'https://demo.atlassian.net';
	await page.route('**/api/oauth', route => route.fulfill({ json: route.request().method() === 'GET' ? { site } : { url: '/login?oauth=finish' } }));
	await page.route('**/api/oauth/finish', route => route.fulfill({ json: {
		user: { id: 'me', name: 'Egor Tester' }, sessionId, site, kind: 'cloud', oauth: true
	} }));
	await page.route('**/api/team-views', route => route.fulfill({ json: [] }));
	await page.goto('/login');
	await page.getByRole('button', { name: 'Continue with Atlassian' }).click();
	await expect(page.getByRole('heading', { name: 'My issues' })).toBeVisible();
}

test('connected Goals merge by ARI, page independently and distinguish direct links from shared issues', async ({ page }) => {
	const { jira } = await planningJira(page);
	const native = { kind: 'goal', id: goal, key: 'REL-1', label: 'Reliability', status: 'ON_TRACK', targetDate: '2027-03-31' };
	const child = { kind: 'goal', id: goal.replace('11111111', '22222222'), key: 'G-2', label: 'Faster responses', status: 'DONE' };
	const direct = { kind: 'project', id: project.id.replace('11111111', '33333333'), key: 'ALT-5', label: 'Alerts' };
	let linked = true;
	await page.route('**/api/planning', route => {
		const req = route.request();
		expect(req.method()).toBe('POST');
		expect(req.headers()['x-jiro-session']).toBe(jira.sessionId);
		const { kind, id, relatedGoal, cursor, section, memberKey } = req.postDataJSON();
		if (section === 'updates') return route.fulfill({ json: {
			notes: [{ date: cursor ? '2026-02-01' : '2026-03-01', summary: cursor ? 'Older milestone' : 'Planning update' }],
			next: cursor ? undefined : 'updates2'
		} });
		if (section === 'risks') return route.fulfill({ json: { notes: [{ summary: 'Need another week' }] } });
		if (req.postDataJSON().relatedProject === direct.id) return route.fulfill({ json: { items: linked ? [native] : [] } });
		if (id === direct.id) return route.fulfill({ json: { items: [direct] } });
		if (id === child.id) return route.fulfill({ json: { items: [child] } });
		if (memberKey && relatedGoal === goal) return route.fulfill({ json: {
			source: native, items: linked ? [child, direct].filter(i => i.key === memberKey) : []
		} });
		if (relatedGoal === child.id) return route.fulfill({ json: { items: [] } });
		if (relatedGoal === goal) return route.fulfill({ json: { items: [kind === 'goal' ? child : direct] } });
		if (id === goal) return route.fulfill({ json: { items: [{ ...native, progress: 35, description: 'Improve reliability' }] } });
		if (cursor === 'next') return route.fulfill({ json: { items: [child] } });
		return route.fulfill({ json: { items: [native], next: 'next' } });
	});
	await oauth(page, jira.sessionId);
	await sidebar(page, 'Goals').click();
	const row = planning(page).getByRole('button', { name: /Reliability/ });
	await expect(row).toContainText('0 of 3 loaded issues done');
	await expect(planning(page).getByText('11111111')).toHaveCount(0);
	await page.getByRole('button', { name: 'Load more goals' }).click();
	const other = planning(page).getByText('Faster responses');
	await expect(other).toBeVisible();
	await tab(page, 'Active').click();
	await expect(other).toHaveCount(0);
	await row.click();
	await expect(page.getByRole('progressbar', { name: 'Atlassian progress' })).toHaveAttribute('value', '35');
	await expect(page.getByText('Improve reliability')).toBeVisible();
	await expect(page.getByRole('region', { name: 'Subgoals' }).getByText('Faster responses')).toBeVisible();
	const projects = planning(page).getByRole('region', { name: 'Projects' });
	await expect(projects.getByRole('button', { name: /Alerts.*Direct/ })).toBeVisible();
	await expect(projects.getByRole('button', { name: /Redesign.*Shared issues/ })).toBeVisible();
	await planning(page).getByRole('button', { name: /Latest update/ }).click();
	await page.getByRole('button', { name: 'Load more updates' }).click();
	await expect(page.getByText('Older milestone')).toBeVisible();
	await tab(page, 'Overview').click();
	await projects.getByRole('button', { name: /Alerts.*Direct/ }).click();
	const reverse = planning(page).getByRole('button', { name: /Reliability.*Direct/ });
	await expect(reverse).toBeVisible();
	linked = false;
	await page.getByRole('button', { name: 'Refresh', exact: true }).click();
	await expect(reverse).toHaveCount(0);
	await tab(page, 'Activity').click();
	await page.getByRole('button', { name: 'Show open risks' }).click();
	await expect(page.getByText('Need another week')).toBeVisible();
	await page.setViewportSize({ width: 320, height: 580 });
	await tab(page, 'Issues').click();
	await expect(page.getByRole('button', { name: 'Display', exact: true })).toBeInViewport();
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
	await page.setViewportSize({ width: 1280, height: 720 });
	await page.goBack();
	await expect(page.getByText('Improve reliability')).toBeVisible();
	linked = true;
	await page.getByRole('region', { name: 'Subgoals' }).getByText('Faster responses').click();
	await expect(page.getByRole('heading', { name: 'Faster responses' })).toBeVisible();
	await expect(planning(page).getByRole('button', { name: /Reliability/ })).toBeVisible();
	expect(jira.writes).toEqual([]);
});

test('a session rejection on a continuation hides all planning results and rejects a late risk', async ({ page }) => {
	const { jira } = await planningJira(page);
	await oauth(page, jira.sessionId);
	const native = { ...project, kind: 'project', label: 'Launch forecast' };
	const risk = Promise.withResolvers<void>();
	const started = Promise.withResolvers<void>();
	let probes = 0;
	await page.route('**/api/planning', async route => {
		const { section, cursor } = route.request().postDataJSON();
		if (cursor) return route.fulfill({ status: 401, json: {} });
		if (section === 'risks') {
			started.resolve();
			await risk.promise;
			return route.fulfill({ json: { notes: [{ summary: 'Delayed risk' }] } });
		}
		if (section === 'updates') return route.fulfill({ json: { notes: [{ summary: 'First update' }], next: 'more' } });
		return route.fulfill({ json: { items: [native] } });
	});
	await sidebar(page, 'Projects').click();
	await planning(page).getByText(native.label).click();
	await tab(page, 'Activity').click();
	await expect(planning(page).getByText('First update')).toBeVisible();
	await page.route('**/api/2/myself', route => { probes++; return route.fallback(); });
	await page.getByRole('button', { name: 'Show open risks' }).click();
	await started.promise;
	try {
		await page.getByRole('button', { name: 'Load more updates' }).click();
		await expect(planning(page).getByText('First update')).toHaveCount(0);
		await expect.poll(() => probes).toBeGreaterThan(0);
	} finally { risk.resolve(); }
	await expect(planning(page).getByText('This project is unavailable.')).toBeVisible();
	await expect(planning(page).getByText('Delayed risk')).toHaveCount(0);
	await expect(planning(page).getByText(native.label)).toHaveCount(0);
});

test('one workspace sign-in covers all products, old sessions keep linked work pending renewal', async ({ page }) => {
	const { jira } = await planningJira(page);
	const site = 'https://demo.atlassian.net';
	let authorizations = 0;
	let renew = true;
	await page.route('**/api/planning', route => route.fulfill(renew
		? { status: 428, json: {} }
		: { json: { items: [{ ...project, kind: 'project', label: 'Native project' }] } }));
	await oauth(page, jira.sessionId);
	const key = 'jiro.session.' + site;
	const marker = await page.evaluate(key => localStorage.getItem(key), key);
	expect(marker).toBeTruthy();
	await page.route('**/api/oauth/finish', route => route.fulfill({ json: {
		user: { id: 'me', name: 'Egor Tester' }, sessionId: jira.sessionId, site, kind: 'cloud', oauth: true, renewed: true
	} }));
	await page.route('**/api/oauth', route => {
		const req = route.request();
		expect(req.headers()['x-jiro-session']).toBe(jira.sessionId);
		if (req.method() === 'GET') return route.fulfill({ json: {
			site, features: { planning: !renew, write: !renew, confluence: !renew, assets: !renew, renew }
		} });
		authorizations++;
		expect(req.postDataJSON()).toEqual({ site, account: 'me' });
		if (authorizations === 1) return route.fulfill({ status: 409, json: {} });
		renew = false;
		return route.fulfill({ json: { url: '/login?oauth=finish' } });
	});
	await page.reload();
	const login = page.getByRole('button', { name: 'Sign in with Atlassian', exact: true });
	await expect(login).toBeVisible();
	await sidebar(page, 'Projects').click();
	await expect(planning(page).getByRole('button', { name: /Redesign/ })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Connect Atlassian' })).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'New project' })).toHaveCount(0);
	expect(authorizations).toBe(0);
	await login.click();
	await expect(page.getByText(/connection changed/i)).toBeVisible();
	await expect(login).toBeEnabled();
	await login.click();
	await expect(page.getByRole('heading', { name: 'My issues' })).toBeVisible();
	expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe(marker);
	await sidebar(page, 'Projects').click();
	await expect(planning(page).getByText('Native project')).toBeVisible();
	await expect(page.getByRole('button', { name: 'New project' })).toBeVisible();
	await expect(login).toHaveCount(0);
	expect(authorizations).toBe(2);
	expect(jira.writes).toEqual([]);
});

test('find in directory and quick find keep projects distinct from spaces and views', async ({ page }) => {
	await planningJira(page);
	await signIn(page);
	await sidebar(page, 'Projects').click();
	await expect(planning(page).getByText('Redesign')).toBeVisible();
	await page.keyboard.press('/');
	const find = page.getByRole('searchbox', { name: 'Find in Projects' });
	await expect(find).toBeFocused();
	await find.fill('no match');
	await expect(planning(page).getByText('Redesign')).toHaveCount(0);
	await page.keyboard.press('Escape');
	await expect(planning(page).getByText('Redesign')).toBeVisible();
	await page.keyboard.press('ControlOrMeta+k');
	const dialog = page.getByRole('dialog', { name: 'Quick find' });
	await dialog.getByRole('textbox').fill('Redesign');
	await dialog.getByRole('group', { name: 'Projects', exact: true }).getByRole('option', { name: /Redesign/ }).click();
	await expect(page.getByRole('heading', { name: 'Redesign', exact: true })).toBeVisible();
});

test('personal directory filters never mix unrelated Jira rows or restore a denied private selection', async ({ page }) => {
	const { jira } = await planningJira(page);
	const scopes: string[] = [];
	await page.route('**/api/planning', route => {
		const { scope } = route.request().postDataJSON();
		scopes.push(scope || 'all');
		if (scope === 'starred') return route.fulfill({ status: 403, json: {} });
		return route.fulfill({ json: { items: [
			{ kind: 'project', id: project.id.replace('11111111', '44444444'), label: 'Launch', key: 'P-4', status: 'ON_TRACK' }
		] } });
	});
	await oauth(page, jira.sessionId);
	await sidebar(page, 'Projects').click();
	await expect(planning(page).getByText('Redesign')).toBeVisible();
	await expect(planning(page).getByText('Launch')).toBeVisible();
	const filter = page.getByRole('button', { name: 'Filter', exact: true });
	async function select(label: string) {
		await filter.click();
		await page.getByRole('combobox', { name: 'Show', exact: true }).selectOption({ label });
		await page.keyboard.press('Escape');
	}
	await select('Owned by me');
	await expect(page.getByRole('button', { name: 'Clear Owned by me' })).toBeVisible();
	await expect(planning(page).getByText('Redesign')).toHaveCount(0);
	await expect(planning(page).getByText('Launch')).toBeVisible();
	await select('Starred in Atlassian');
	await expect(planning(page).getByText(/Couldn’t load projects/)).toBeVisible();
	await expect(planning(page).getByText('Launch')).toHaveCount(0);
	await expect(planning(page).getByText('Redesign')).toHaveCount(0);
	await page.getByRole('button', { name: 'Clear Starred in Atlassian' }).click();
	await expect(planning(page).getByText('Redesign')).toBeVisible();
	expect(scopes).toEqual(['all', 'mine', 'starred', 'all']);
});

test('a later Jira page with only a Goal ID can be opened and revisited', async ({ page }) => {
	const { jira } = await planningJira(page);
	await page.route('**/api/2/search/jql', route => {
		const { jql, nextPageToken } = route.request().postDataJSON();
		if (!jql.startsWith('cf[13548]')) return route.fallback();
		return route.fulfill({ json: nextPageToken
			? { issues: [jira.issues[2]], isLast: true }
			: { issues: [jira.issues[3]], nextPageToken: 'next' } });
	});
	await signIn(page);
	await sidebar(page, 'Goals').click();
	await planning(page).getByRole('button', { name: 'Load more issues' }).click();
	await planning(page).getByRole('button', { name: /11111111/ }).click();
	await expect(page.getByRole('heading', { name: '11111111' })).toBeVisible();
	await tab(page, 'Issues').click();
	await expect(planning(page).getByText('DEMO-3', { exact: true })).toBeVisible();
	await page.goBack();
	await expect(planning(page).getByRole('button', { name: /11111111/ })).toBeVisible();
});
