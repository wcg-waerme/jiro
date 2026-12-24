import { expect, test, type Page } from '@playwright/test';
import { fakeJira, signIn } from './jira.ts';

const site = 'https://demo.atlassian.net';
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const row = (page: Page) => page.locator('main [data-key="DEMO-2"]');
const composer = (page: Page) => page.locator('aside form .tiptap');
async function account(page: Page) {
	await page.locator('[popovertarget="workspace"]').click();
	await button(page, 'Personal settings').click();
	await button(page, 'Account').click();
}
async function provider(page: Page, onFinish: () => void) {
	const flow = { required: false, started: 0 };
	await page.route('**/api/oauth', (route) => {
		const req = route.request();
		if (req.method() === 'GET') return route.fulfill({ json: {
			site, upgrade: true, required: flow.required,
			profile: req.headers()['x-jiro-resume'] && { account: 'me', sessionId: 'demo-login' }
		} });
		expect(req.headers()['x-jiro-session']).toBe('demo-login');
		expect(req.postDataJSON()).toEqual({ site, account: 'me' });
		flow.started++;
		return route.fulfill({ json: { url: '/login?oauth=upgrade' } });
	});
	await page.route('**/api/oauth/finish', (route) => {
		const req = route.request();
		expect(req.headers()['x-jiro-session']).toBe('demo-login');
		expect(req.postDataJSON()).toEqual({ site, account: 'me' });
		onFinish();
		return route.fulfill({ json: {
			site, kind: 'cloud', user: { id: 'me', name: 'Egor Tester' }, oauth: true, sessionId: 'new-session'
		} });
	});
	await page.route('**/api/team-views', (route) => route.fulfill({ json: [] }));
	return flow;
}

test('the mobile admin guide copies only public setup values and makes no configuration writes', async ({ page }) => {
	await page.setViewportSize({ width: 382, height: 580 });
	await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', {
		value: { writeText: async (value: string) => sessionStorage.setItem('test-copy', value) }
	}));
	let reads = 0;
	await page.route('**/api/oauth', (route) => {
		expect(route.request().method()).toBe('GET');
		reads++;
		return route.fulfill({ json: { site: null } });
	});
	await page.goto('/login');
	const opener = button(page, 'Set up Atlassian sign-in');
	await opener.click();
	const guide = page.getByRole('dialog', { name: 'Set up Atlassian sign-in' });
	const next = button(page, 'Next');
	await guide.getByLabel('Jira Cloud address').fill('https://unrelated.invalid');
	await expect(next).toBeDisabled();
	await guide.getByLabel('Jira Cloud address').fill(site + '/');
	await next.click();
	const address = 'https://' + new URL(page.url()).host;
	await button(page, 'Copy Callback URL').click();
	const copied = () => page.evaluate(() => sessionStorage.getItem('test-copy'));
	expect(await copied()).toBe(address + '/api/oauth/callback');
	await next.click();
	await expect(guide).toContainText('delete:project-role:jira');
	await expect(guide).toContainText('read:jql:jira');
	await expect(next).toBeInViewport();
	await next.click();
	await button(page, 'Copy Environment template').click();
	const template = await copied();
	expect(template).toContain('ORIGIN=' + address);
	expect(template).toContain('JIRO_OAUTH_SITE=' + site);
	expect(template).toContain('JIRO_OAUTH_CLIENT_SECRET=<client-secret>');
	await expect(guide.locator('input')).toHaveCount(0);
	await next.click();
	await button(page, 'Check configuration').click();
	await expect(guide.getByRole('status')).toContainText('Check the HTTPS origin');
	expect(reads).toBe(2);
	await page.keyboard.press('Escape');
	await expect(opener).toBeFocused();
});

test('same-account upgrade retires other tabs and cached issues, keeping drafts and unrelated media', async ({ page, context }) => {
	const jira = await fakeJira(page);
	await signIn(page);
	await row(page).click();
	await composer(page).fill('Saved across the switch');
	await page.locator('aside').getByRole('button', { name: 'Back to list' }).click();
	const other = await context.newPage();
	await fakeJira(other);
	await other.goto('/');
	await expect(row(other)).toBeVisible();
	await page.evaluate(async () => {
		const cache = await caches.open('jiro-files');
		for (const h of ['demo', 'another']) await cache.put('/api/jira/' + h + '.atlassian.net/api/3/attachment/content/8', new Response('test'));
	});
	const flow = await provider(page, () => {
		jira.sessionId = 'new-session';
		jira.offline = true;
	});
	await account(page);
	await button(page, 'Switch to Atlassian sign-in').click();
	await expect(page.getByText('This switch is permanent', { exact: false })).toBeVisible();
	await button(page, 'Confirm and continue with Atlassian').click();
	await expect(other).toHaveURL(/\/login$/);
	await expect(page.getByRole('heading', { name: 'My issues' })).toBeVisible();
	expect(flow.started).toBe(1);
	await expect(row(page)).toHaveCount(0);
	expect(await page.evaluate(async () => (await (await caches.open('jiro-files')).keys()).map((r) => new URL(r.url).pathname)))
		.toEqual(['/api/jira/another.atlassian.net/api/3/attachment/content/8']);
	jira.offline = false;
	await page.reload();
	await row(page).click();
	await expect(composer(page)).toHaveText('Saved across the switch');
	await page.locator('aside').getByRole('button', { name: 'Back to list' }).click();
	await account(page);
	await expect(page.getByText('Signed in with Atlassian (OAuth)')).toBeVisible();
	await expect(button(page, 'Switch to Atlassian sign-in')).toHaveCount(0);
});

test('pending changes stop migration, but another device can reconnect and resume its own queue', async ({ page }) => {
	await page.route('**/api/privacy', (route) => route.fulfill({ json: { minimize: true } }));
	const jira = await fakeJira(page);
	await signIn(page);
	await row(page).click();
	await composer(page).fill('Queued before the switch');
	jira.offline = true;
	await composer(page).press('ControlOrMeta+Enter');
	await expect(composer(page)).toHaveText('');
	await page.locator('aside').getByRole('button', { name: 'Back to list' }).click();
	const flow = await provider(page, () => {
		jira.sessionId = 'new-session';
		jira.offline = false;
	});
	await account(page);
	await button(page, 'Switch to Atlassian sign-in').click();
	await button(page, 'Confirm and continue with Atlassian').click();
	await expect(page.getByText('Finish pending changes', { exact: false })).toBeVisible();
	expect(flow.started).toBe(0);
	flow.required = true;
	await page.goto('/login');
	await button(page, 'Continue with Atlassian').click();
	await button(page, 'Review unsent work').click();
	await page.getByRole('dialog', { name: 'Unsent work' }).locator('summary').click();
	expect(jira.writes.filter(w => w.path.endsWith('/comment'))).toHaveLength(0);
	await button(page, 'Approve retry for DEMO-2').click();
	await expect.poll(() => jira.writes.filter((w) => w.path.endsWith('/comment'))).toHaveLength(1);
	expect(flow.started).toBe(1);
});

test('a new app profile can reconnect a verified cookie without a local login record', async ({ page }) => {
	const jira = await fakeJira(page);
	const flow = await provider(page, () => jira.sessionId = 'new-session');
	flow.required = true;
	await page.goto('/login');
	await expect(page.getByRole('heading', { name: 'Reconnect Jira' })).toBeVisible();
	await button(page, 'Continue with Atlassian').click();
	await expect(row(page)).toBeVisible();
	expect(flow.started).toBe(1);
});

test('an expired inherited cookie without a profile can only reconnect through the provider', async ({ page }) => {
	const jira = await fakeJira(page);
	await page.route('**/api/oauth', (route) => {
		const req = route.request();
		if (req.method() === 'GET') return route.fulfill({ json: {
			site, upgrade: true, required: true, reconnect: true,
			orphan: req.headers()['x-jiro-resume'] && { sessionId: 'old-session' }
		} });
		expect(req.headers()['x-jiro-session']).toBe('old-session');
		expect(req.postDataJSON()).toEqual({ site, reconnect: true });
		return route.fulfill({ json: { url: '/login?oauth=finish' } });
	});
	await page.route('**/api/oauth/finish', (route) => {
		jira.sessionId = 'new-session';
		return route.fulfill({ json: {
			site, kind: 'cloud', user: { id: 'me', name: 'Egor Tester' }, oauth: true, sessionId: 'new-session'
		} });
	});
	await page.route('**/api/team-views', (route) => route.fulfill({ json: [] }));
	await page.goto('/login');
	await button(page, 'Continue with Atlassian').click();
	await expect(row(page)).toBeVisible();
});

test('reporting mode reloads OAuth issues from Jira and keeps local drafts', async ({ page }) => {
	await page.route('**/api/privacy', (route) => route.fulfill({ json: { minimize: true } }));
	const jira = await fakeJira(page);
	await signIn(page);
	await provider(page, () => jira.sessionId = 'new-session');
	await account(page);
	await button(page, 'Switch to Atlassian sign-in').click();
	// Signed-out and token pages also check privacy. Wait for this OAuth session's verified request.
	const started = page.waitForRequest(r => r.url().endsWith('/api/2/myself') && r.headers()['x-jiro-session'] === 'new-session');
	await button(page, 'Confirm and continue with Atlassian').click();
	await started;
	await row(page).click();
	await composer(page).fill('Local draft');
	await page.locator('aside').getByRole('button', { name: 'Back to list' }).click();
	jira.offline = true;
	await page.reload();
	await expect(page.getByRole('heading', { name: 'My issues' })).toBeVisible();
	await expect(row(page)).toHaveCount(0);
	jira.offline = false;
	await page.reload();
	await row(page).click();
	await expect(composer(page)).toHaveText('Local draft');
});

async function cachedOAuth(page: Page) {
	const state = { mode: 'allow', probes: 0 };
	await page.route('**/api/privacy', (route) => {
		state.probes++;
		if (state.mode === 'unknown') return route.abort('internetdisconnected');
		return route.fulfill({ json: { minimize: state.mode === 'minimize' } });
	});
	const jira = await fakeJira(page);
	await signIn(page);
	await provider(page, () => jira.sessionId = 'new-session');
	await account(page);
	await button(page, 'Switch to Atlassian sign-in').click();
	// Signed-out and token pages also check privacy. Wait for this OAuth session's verified request.
	const started = page.waitForRequest(r => r.url().endsWith('/api/2/myself') && r.headers()['x-jiro-session'] === 'new-session');
	await button(page, 'Confirm and continue with Atlassian').click();
	await started;
	await expect.poll(() => state.probes).toBeGreaterThan(0);
	await expect(row(page)).toBeVisible();
	await expect.poll(() => snapshot(page)).toMatchObject({ issue: true, list: true, schema: 14 });
	return { jira, state };
}

function snapshot(page: Page) {
	return page.evaluate(async (path) => {
		const db = await import(path);
		const { kv, issues, lists } = await db.load();
		return {
			issue: issues.some((i: { key: string }) => i.key === 'DEMO-2'),
			list: !!Object.keys(lists).length, schema: kv.schema,
			pending: kv.queue?.length ?? 0, cacheable: db.canCache()
		};
	}, '/src/lib/shared/db/db.ts');
}

test('a failed policy lookup hides a populated OAuth cache without a destructive schema migration', async ({ page }) => {
	const { state } = await cachedOAuth(page);
	state.mode = 'unknown';
	await page.reload();
	await expect(page.getByRole('heading', { name: 'My issues' })).toBeVisible();
	await expect(row(page)).toHaveCount(0);
	expect(await snapshot(page)).toMatchObject({ issue: false, list: false, cacheable: false });
	state.mode = 'allow';
	// Block any Jira download that could conceal destruction of the local rows.
	await page.route('**/api/jira/**/search**', (route) => route.abort('internetdisconnected'));
	await page.reload();
	await expect(row(page)).toBeVisible();
	expect(await snapshot(page)).toMatchObject({ issue: true, list: true, schema: 14 });
});

test('reconnect rechecks policy before replay, purges downloads and preserves the comment', async ({ page }) => {
	const { state, jira } = await cachedOAuth(page);
	await row(page).click();
	await composer(page).fill('Pending across reconnect');
	jira.offline = true;
	state.mode = 'unknown';
	await page.evaluate(() => window.dispatchEvent(new Event('offline')));
	await composer(page).press('ControlOrMeta+Enter');
	await expect.poll(() => snapshot(page)).toMatchObject({ pending: 1 });
	jira.offline = false;
	const probes = state.probes;
	await page.evaluate(() => window.dispatchEvent(new Event('online')));
	await expect.poll(() => state.probes).toBeGreaterThan(probes);
	expect(jira.writes.filter((w) => w.path.endsWith('/comment'))).toHaveLength(0);
	state.mode = 'minimize';
	await page.evaluate(() => window.dispatchEvent(new Event('online')));
	await expect.poll(() => jira.writes.filter((w) => w.path.endsWith('/comment'))).toHaveLength(1);
	await expect.poll(() => snapshot(page)).toMatchObject({ pending: 0, cacheable: false });
	// Inspect persisted data after permitting reads again, without another page load.
	state.mode = 'allow';
	await page.evaluate(async (path) => (await import(path)).revalidate(true), '/src/lib/modules/session/model/resume.model.ts');
	// The old page must not write pre-minimization data back out of memory.
	await expect.poll(() => snapshot(page)).toMatchObject({ issue: false, list: false, cacheable: false });
	await page.reload();
	await expect.poll(() => snapshot(page)).toMatchObject({ cacheable: true });
});

test('a revoked OAuth login does not replay an offline comment after restoring a page', async ({ page }) => {
	const { jira, state } = await cachedOAuth(page);
	await row(page).click();
	await composer(page).fill('Keep this until I reconnect');
	state.mode = 'unknown';
	await page.evaluate(() => window.dispatchEvent(new Event('offline')));
	await composer(page).press('ControlOrMeta+Enter');
	await expect.poll(() => snapshot(page)).toMatchObject({ pending: 1 });
	await page.route('**/api/jira/**/api/2/myself', (r) => r.fulfill({ status: 401, json: {} }));
	state.mode = 'allow';
	await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
	await expect(page).toHaveURL(/\/login$/);
	expect(jira.writes.filter((w) => w.path.endsWith('/comment'))).toHaveLength(0);
	await expect.poll(() => page.evaluate(async (path) => {
		const db = await import(path);
		const pending = await db.readQueue({ site: 'https://demo.atlassian.net', user: { id: 'me' }, oauth: true });
		return [pending.length, (await db.everySite('me')).length];
	}, '/src/lib/shared/db/db.ts')).toEqual([1, 0]);
});

test('a late allow response cannot reopen the cache after another tab confirms minimization', async ({ page, context }) => {
	const { state } = await cachedOAuth(page);
	const other = await context.newPage();
	const second = await fakeJira(other);
	second.sessionId = 'new-session';
	await other.route('**/api/team-views', (r) => r.fulfill({ json: [] }));
	await other.route('**/api/privacy', (r) => r.fulfill({ json: { minimize: state.mode === 'minimize' } }));
	await other.goto('/');
	await expect(row(other)).toBeVisible();
	let release!: () => void;
	const held = new Promise<void>((resolve) => { release = resolve; });
	let waiting = false;
	await page.route('**/api/privacy', async (route) => {
		waiting = true;
		await held;
		await route.fulfill({ json: { minimize: false } });
	}, { times: 1 });
	await page.evaluate(() => window.dispatchEvent(new Event('online')));
	await expect.poll(() => waiting).toBe(true);
	state.mode = 'minimize';
	const before = state.probes;
	await other.evaluate(() => window.dispatchEvent(new Event('online')));
	await expect.poll(() => state.probes).toBeGreaterThan(before);
	release();
	await expect.poll(() => snapshot(page)).toMatchObject({ cacheable: false, issue: false });
	await expect.poll(() => snapshot(other)).toMatchObject({ cacheable: false, issue: false });
});

test('overdue and undated work stays local until reviewed by its owner', async ({ page }) => {
	const { state, jira } = await cachedOAuth(page);
	state.mode = 'minimize';
	await page.evaluate(async (path) => {
		const db = await import(path);
		const savedAt = Date.now() - 31 * 86_400_000;
		await db.writeQueue([{ key: 'DEMO-2', method: 'POST', path: 'api/3/issue/DEMO-2/comment',
			body: { body: 'Check old comment first' }, label: 'Comment', savedAt }]);
		localStorage.setItem('jiro.drafts.["https://demo.atlassian.net","me"].DEMO-1:jsm:internal', JSON.stringify('Private note'));
		localStorage.setItem('jiro.drafts.["https://demo.atlassian.net","other"].DEMO-3', JSON.stringify('Another owner'));
	}, '/src/lib/shared/db/db.ts');
	await page.reload();
	const review = button(page, 'Review unsent work');
	await expect(review).toHaveText('Review (2)');
	await page.evaluate(() => window.dispatchEvent(new Event('online')));
	await expect(row(page)).toBeVisible();
	expect(jira.writes.filter(w => w.path.endsWith('/comment'))).toHaveLength(0);
	await review.click();
	const panel = page.getByRole('dialog', { name: 'Unsent work' });
	await expect(panel).toContainText('DEMO-1');
	await expect(panel).not.toContainText('DEMO-3');
	await button(page, 'Keep draft').click();
	await expect(review).toHaveText('Review (1)');
	await panel.locator('summary').click();
	await expect(panel).toContainText('Check old comment first');
	await button(page, 'Approve retry for DEMO-2').click();
	await expect.poll(() => jira.writes.filter(w => w.path.endsWith('/comment'))).toHaveLength(1);
	await expect(review).toHaveCount(0);
	await page.reload();
	await expect(row(page)).toBeVisible();
	await expect(review).toHaveCount(0);
	const drafts = await page.evaluate(() => Object.entries(localStorage).filter(([k]) => k.startsWith('jiro.drafts.')).map(([,v]) => JSON.parse(v)));
	expect(drafts.sort()).toEqual(['Another owner', 'Private note']);
});

test('review cannot approve a replacement write from a different tab', async ({ page }) => {
	const { jira } = await cachedOAuth(page);
	await page.evaluate(async (path) => {
		const db = await import(path);
		const queue = await import('/src/lib/modules/issue/model/' + 'queue.model.ts');
		const entry = { key: 'DEMO-2', method: 'POST', path: 'api/3/issue/DEMO-2/comment', body: { body: 'Original' }, label: 'Comment' };
		await db.writeQueue([{ ...entry, body: { body: 'Replacement' } }]);
		if (await queue.approvePending(0, entry)) throw new Error('Approved a different write');
		if ((await db.readQueue())[0].body.body !== 'Replacement') throw new Error('Lost the newer write');
	}, '/src/lib/shared/db/db.ts');
	expect(jira.writes.filter(w => w.path.endsWith('/comment'))).toHaveLength(0);
});

test('a queued mention holds subsequent work on that issue only', async ({ page }) => {
	const { jira } = await cachedOAuth(page);
	await page.route('**/api/jira/**/api/3/user?*', r => r.fulfill({ json: { accountId: 'member', active: true, displayName: 'Member' } }));
	await page.evaluate(async path => {
		const db = await import(path);
		const entry = (key: string, body: unknown) => {
			const id = crypto.randomUUID();
			return {
				key, label: 'Comment', method: 'POST', path: 'api/3/issue/' + key + '/comment', savedAt: Date.now(),
				body: { body, properties: [{ key: 'jiro.submission', value: { id } }] },
				submission: { id, author: 'me', known: [], attempted: false }
			};
		};
		await db.writeQueue([
			entry('DEMO-2', { type: 'doc', content: [{ type: 'mention', attrs: { id: 'member' } }] }),
			entry('DEMO-2', 'Later'), entry('DEMO-1', 'Independent')
		]);
	}, '/src/lib/shared/db/db.ts');
	await page.reload();
	await expect(button(page, 'Review unsent work')).toHaveText('Review (1)');
	await page.evaluate(() => window.dispatchEvent(new Event('online')));
	const sent = () => jira.writes.filter(w => w.path.endsWith('/comment')).map(w => w.path.split('/').at(-2));
	await expect.poll(sent).toEqual(['DEMO-1']);
	await button(page, 'Review unsent work').click();
	const panel = page.getByRole('dialog', { name: 'Unsent work' });
	await panel.locator('summary').click();
	await expect(panel).toContainText('member');
	await button(page, 'Approve retry for DEMO-2').click();
	await expect.poll(sent).toEqual(['DEMO-1', 'DEMO-2', 'DEMO-2']);
});

test('recent structured mentions prompt local review again only on a real edit', async ({ page }) => {
	const { jira } = await cachedOAuth(page);
	const write = (label: string) => page.evaluate(async ({ label, site }) => {
		const { draftsFor } = await import('/src/lib/modules/issue/model/' + 'drafts.model.ts');
		const drafts = draftsFor(site, 'me');
		const item = { type: 'doc', content: [{ type: 'paragraph',
			content: [{ type: 'mention', attrs: { id: 'member', label } }, { type: 'text', text: label }] }] };
		drafts.setKey('DEMO-1:jsm:internal', item);
		drafts.setKey('DEMO-2', 'free text only');
		draftsFor(site, 'another').setKey('DEMO-3', item);
	}, { label, site });
	await write('First');
	const review = button(page, 'Review unsent work');
	await expect(review).toHaveText('Review (1)');
	await review.click();
	await expect(page.getByRole('dialog', { name: 'Unsent work' })).toContainText('DEMO-1 · internal');
	await button(page, 'Remind in 30 days').click();
	await expect(review).toHaveCount(0);
	await write('First');
	await page.reload();
	await expect(row(page)).toBeVisible();
	await expect(review).toHaveCount(0);
	await write('Edited');
	await expect(review).toHaveText('Review (1)');
	expect(jira.writes.filter(w => w.path.endsWith('/comment'))).toHaveLength(0);
});

test('a new OAuth login holds previous approvals and an old tab cannot overwrite them', async ({ page }) => {
	const { jira } = await cachedOAuth(page);
	const queued = await page.evaluate(async path => {
		const db = await import(path);
		const [old] = await db.everySite('me');
		const item = { key: 'DEMO-2', label: 'Comment', method: 'POST', path: 'api/3/issue/DEMO-2/comment',
			body: { body: 'Kept across grants' }, savedAt: Date.now(), reviewedAt: Date.now() };
		await db.writeQueue([item]);
		await db.login({ ...old, sessionId: 'next-session' }, old);
		let staleRejected = false;
		try { await db.writeQueue([]); } catch { staleRejected = true; }
		return { staleRejected, entries: await db.readQueue() };
	}, '/src/lib/shared/db/db.ts');
	expect(queued.staleRejected).toBe(true);
	expect(queued.entries).toHaveLength(1);
	expect(queued.entries[0]).not.toHaveProperty('reviewedAt');
	expect(queued.entries[0].reviewRequired).toBe(true);
	jira.sessionId = 'next-session';
	await page.reload();
	const review = button(page, 'Review unsent work');
	await expect(review).toHaveText('Review (1)');
	await page.evaluate(() => window.dispatchEvent(new Event('online')));
	await expect(row(page)).toBeVisible();
	const sent = () => jira.writes.filter(w => w.path.endsWith('/comment'));
	expect(sent()).toHaveLength(0);
	await review.click();
	const panel = page.getByRole('dialog', { name: 'Unsent work' });
	await panel.locator('summary').click();
	await expect(panel).toContainText('Kept across grants');
	await button(page, 'Approve retry for DEMO-2').click();
	await expect.poll(sent).toHaveLength(1);
	await expect(review).toHaveCount(0);
});

test('returning at sign-in cleans inactive OAuth downloads without signing in or losing work', async ({ page }) => {
	let enabled = false;
	await page.route('**/api/privacy', route => enabled ? route.fulfill({ json: { minimize: true } }) : route.abort());
	await page.goto('/login');
	const path = '/src/lib/shared/db/db.ts';
	await page.evaluate(async ({ path, site }) => {
		const db = await import(path);
		const owner = { site, user: { id: 'me' }, oauth: true, sessionId: 'old' };
		await db.login(owner);
		await db.use(owner);
		db.verified('allow');
		await db.putIssues([{ key: 'DEMO-9' }]);
		await db.set('favorites', ['cached']);
		await db.set('views', [{ id: 'local', name: 'Mine', jql: 'reporter = member' }]);
		await db.writeQueue([{ key: 'DEMO-1', body: 'Keep' }]);
		const suffix = JSON.stringify([site, 'me']);
		localStorage.setItem('jiro.drafts.' + suffix + '.DEMO-2', JSON.stringify('Draft'));
		localStorage.setItem('jiro.people.' + suffix, '["selected"]');
		localStorage.setItem('jiro.facets.' + suffix, '["r:member"]');
		localStorage.setItem('jiro.people', 'unowned');
		localStorage.setItem('jiro.people.' + JSON.stringify([site, 'other']), 'other');
		await (await caches.open('jiro-files')).put('/stale', new Response('picture'));
	}, { path, site });
	await page.reload();
	const inspect = () => page.evaluate(async ({ path, site }) => {
		const db = await import(path);
		const owner = { site, user: { id: 'me' }, oauth: true, sessionId: 'old' };
		await db.use(owner);
		db.verified('allow');
		const { issues, kv } = await db.load();
		const suffix = JSON.stringify([site, 'me']);
		return { count: issues.length, favorites: !!kv.favorites, views: await db.localViewCount(owner),
			queued: kv.queue?.length, draft: !!localStorage.getItem('jiro.drafts.' + suffix + '.DEMO-2'),
			people: !!localStorage.getItem('jiro.people.' + suffix), facets: !!localStorage.getItem('jiro.facets.' + suffix),
			unowned: localStorage.getItem('jiro.people'), other: localStorage.getItem('jiro.people.' + JSON.stringify([site, 'other'])),
			picture: !!await caches.match('/stale') };
	}, { path, site });
	const work = { views: 1, queued: 1, draft: true, unowned: 'unowned', other: 'other' };
	expect(await inspect()).toEqual({ ...work, count: 1, favorites: true, people: true, facets: true, picture: true });
	enabled = true;
	await page.evaluate(() => window.dispatchEvent(new Event('online')));
	await expect.poll(inspect).toEqual({ ...work, count: 0, favorites: false, people: false, facets: false, picture: false });
});

test('legacy OAuth queries require owner review and cannot be published or removed by a stale decision', async ({ page }) => {
	const { jira, state } = await cachedOAuth(page);
	const path = '/src/lib/shared/db/db.ts';
	const put = (jql: string) => page.evaluate(async ({ path, jql }) => {
		const db = await import(path);
		await db.set('views', [{ id: 'local', name: 'Private query', jql }]);
	}, { path, jql });
	await put('reporter = first');
	await page.reload();
	const review = button(page, 'Review unsent work');
	await expect(review).toHaveText('Review (1)');
	await expect(page.getByText('reporter = first')).toHaveCount(0);
	await review.click();
	await page.getByText('Local view · Private query').click();
	await expect(page.getByText('reporter = first')).toBeVisible();
	await put('reporter = second');
	page.once('dialog', d => d.accept());
	await button(page, 'Discard local view').click();
	await expect(page.getByRole('dialog', { name: 'Unsent work' })).toHaveCount(0);
	state.mode = 'minimize';
	await page.reload();
	await review.click();
	await page.getByText('Local view · Private query').click();
	await expect(page.getByText('reporter = second')).toBeVisible();
	page.once('dialog', d => d.dismiss());
	await button(page, 'Discard local view').click();
	await expect(review).toHaveText('Review (1)');
	page.once('dialog', d => d.accept());
	await button(page, 'Discard local view').click();
	await expect(review).toHaveCount(0);
	await page.reload();
	await expect(row(page)).toBeVisible();
	await expect(review).toHaveCount(0);
	expect(jira.writes.filter(w => w.path.includes('/filter'))).toHaveLength(0);
});

test('an unmarked legacy comment with a lost response needs a new decision before retry', async ({ page }) => {
	const { jira } = await cachedOAuth(page);
	await page.evaluate(async path => {
		const db = await import(path);
		await db.writeQueue([{ key: 'DEMO-2', method: 'POST', path: 'api/3/issue/DEMO-2/comment',
			body: { body: 'Legacy' }, label: 'Comment', savedAt: Date.now() }]);
	}, '/src/lib/shared/db/db.ts');
	await page.reload();
	const review = button(page, 'Review unsent work');
	await expect(review).toHaveText('Review (1)');
	const sent = () => jira.writes.filter(w => w.path.endsWith('/comment'));
	expect(sent()).toHaveLength(0);
	await review.click();
	await page.getByRole('dialog', { name: 'Unsent work' }).locator('summary').click();
	jira.dropCommentResponse = true;
	await button(page, 'Approve retry for DEMO-2').click();
	await expect.poll(sent).toHaveLength(1);
	await page.reload();
	await expect(review).toHaveText('Review (1)');
	await expect(row(page)).toBeVisible();
	expect(sent()).toHaveLength(1);
});

for (const outcome of ['updated', 'closed', 'forbidden']) test('a second person in minimized work · ' + outcome, async ({ page }) => {
	const { jira, state } = await cachedOAuth(page);
	const requests: string[] = [];
	await page.route('**/api/jira/**/api/3/user?*', r => {
		requests.push(new URL(r.request().url()).search);
		return r.fulfill(outcome === 'forbidden' ? { status: 403, json: {} } :
			{ json: { accountId: 'member', active: outcome !== 'closed', displayName: 'New name' } });
	});
	await page.evaluate(async ({ path, site }) => {
		const db = await import(path);
		const mention = { type: 'mention', attrs: { id: 'member', text: '@Old name', label: 'Old name' } };
		const doc = { type: 'doc', content: [{ type: 'paragraph', content: [
			{ type: 'text', text: 'Author text' }, mention
		] }] };
		const suffix = JSON.stringify([site, 'me']);
		localStorage.setItem('jiro.drafts.' + suffix + '.DEMO-3:jsm:formatted', JSON.stringify(doc));
		localStorage.setItem('jiro.drafts.' + JSON.stringify([site, 'other']) + '.DEMO-3', JSON.stringify('Other draft'));
		await db.writeQueue([{ key: 'DEMO-2', label: 'Comment', method: 'POST', path: 'api/3/issue/DEMO-2/comment',
			savedAt: Date.now(), body: { body: doc }, submission: { id: 'unique', author: 'me', known: [], attempted: false } }]);
	}, { path: '/src/lib/shared/db/db.ts', site });
	state.mode = 'minimize';
	await page.reload();
	const review = button(page, 'Review unsent work');
	await expect(review).toHaveText('Review (2)');
	const inspect = () => page.evaluate(async ({ path, site }) => {
		const db = await import(path);
		const prefix = 'jiro.drafts.';
		return { draft: localStorage.getItem(prefix + JSON.stringify([site, 'me']) + '.DEMO-3:jsm:formatted'),
			other: localStorage.getItem(prefix + JSON.stringify([site, 'other']) + '.DEMO-3'), queue: await db.readQueue() };
	}, { path: '/src/lib/shared/db/db.ts', site });
	const stored = await inspect();
	expect(JSON.stringify(stored)).not.toContain('Old name');
	expect(stored.draft).toContain('Author text');
	expect(stored.other).toBe('"Other draft"');
	expect(stored.queue[0].verifyPeople).toBe(true);
	const sent = () => jira.writes.filter(w => w.path.endsWith('/comment'));
	expect(sent()).toHaveLength(0);
	await review.click();
	const panel = page.getByRole('dialog', { name: 'Unsent work' });
	await panel.locator('summary').click();
	await button(page, 'Approve retry for DEMO-2').click();
	await expect.poll(() => requests.length).toBe(1);
	expect(requests).toEqual(['?accountId=member']);
	if (outcome === 'updated') {
		await expect.poll(sent).toHaveLength(1);
		expect(JSON.stringify(sent())).toContain('@New name');
		await expect.poll(async () => (await inspect()).queue.length).toBe(0);
	} else {
		await expect.poll(async () => (await inspect()).queue[0]?.reviewRequired).toBe(true);
		await page.reload();
		await expect(review).toHaveText('Review (2)');
		await review.click();
		await panel.locator('summary').click();
		page.once('dialog', d => d.accept());
		await button(page, 'Discard queued change').click();
		await expect.poll(async () => (await inspect()).queue.length).toBe(0);
		expect(sent()).toHaveLength(0);
	}
	state.mode = 'allow';
	await page.reload();
	await expect(row(page)).toBeVisible();
	expect((await inspect()).draft).toEqual(stored.draft);
	await page.locator('[popovertarget="workspace"]').click();
	page.once('dialog', d => d.accept());
	await page.getByRole('button', { name: /^Sign out of / }).click();
	await expect(page).toHaveURL(/\/login$/);
	expect(await inspect()).toMatchObject({ draft: null, other: '"Other draft"' });
});

test('OAuth keeps numeric status choices, never partial people or named conditions', async ({ page }) => {
	const { state } = await cachedOAuth(page);
	state.mode = 'minimize';
	await page.reload();
	await expect(row(page)).toBeVisible();
	const path = '/src/lib/modules/views/model/display.model.ts';
	await page.evaluate(async path => {
		const m = await import(path);
		m.setFacets('mine', ['s:123', 'c:Done']);
		m.setFacets('reported', ['c:Done', 'l:Private']);
		m.setFacets('recent', ['c:Done']);
		m.choose('recent', ['member']);
	}, path);
	const read = () => page.evaluate(async path => (await import(path)).chosenFacets.get(), path);
	await expect.poll(async () => page.evaluate(async path => (await (await import(path)).load()).kv.statusChoices,
		'/src/lib/shared/db/db.ts')).toEqual({ mine: ['s:123', 'c:Done'] });
	await page.reload();
	await expect.poll(read).toEqual({ mine: ['s:123', 'c:Done'] });
});

test('existing token users also review old drafts and changes before replay', async ({ page }) => {
	const jira = await fakeJira(page);
	await signIn(page);
	await expect(row(page)).toBeVisible();
	await page.evaluate(async path => {
		const db = await import(path);
		await db.writeQueue([{ key: 'DEMO-2', method: 'POST', path: 'api/3/issue/DEMO-2/comment',
			body: { body: 'Old pending comment' }, label: 'Comment', savedAt: Date.now() - 91 * 86_400_000 }]);
		localStorage.setItem('jiro.drafts.["https://demo.atlassian.net","me"].DEMO-1', JSON.stringify('Still needed'));
	}, '/src/lib/shared/db/db.ts');
	await page.reload();
	const review = button(page, 'Review unsent work');
	await expect(review).toHaveText('Review (2)');
	await review.click();
	const panel = page.getByRole('dialog', { name: 'Unsent work' });
	await expect(panel).toContainText('Still needed');
	await button(page, 'Keep draft').click();
	await expect(review).toHaveText('Review (1)');
	await panel.locator('summary').click();
	await expect(panel).toContainText('90-day review');
	expect(jira.writes.filter(w => w.path.endsWith('/comment'))).toHaveLength(0);
	await button(page, 'Confirm and retry for DEMO-2').click();
	await expect.poll(() => jira.writes.filter(w => w.path.endsWith('/comment'))).toHaveLength(1);
	await expect(review).toHaveCount(0);
});

test('a suspended OAuth tab handles a late cache barrier even after the policy was relaxed', async ({ page }) => {
	await cachedOAuth(page);
	const cacheable = await page.evaluate(async path => {
		const db = await import(path);
		window.dispatchEvent(new StorageEvent('storage', { key: db.barrier, newValue: 'already-cleared' }));
		db.verified('allow');
		return db.canCache();
	}, '/src/lib/shared/db/db.ts');
	expect(cacheable).toBe(false);
});
