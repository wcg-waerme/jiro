import { test, expect, type Page } from '@playwright/test';

// Separate cookie jars, OPFS databases, localStorage and Cache Storage on the same origin.
test('only a device that received the new policy cleans its local copies', async ({ browser, baseURL }) => {
	const instances = await Promise.all([1, 2].map(() => browser.newContext({ baseURL, serviceWorkers: 'block' })));
	const path = '/src/lib/shared/db/db.ts';
	let minimize = false;
	const inspect = (page: Page) => page.evaluate(async path => {
		const db = await import(path);
		const { kv, issues } = await db.load();
		return { cached: issues.length, work: kv.queue?.length, picture: !!await caches.match('/copy') };
	}, path);
	try {
		const devices = await Promise.all(instances.map(async (context, i) => {
			const page = await context.newPage();
			await page.route('**/api/privacy', r => r.fulfill({ json: { minimize } }));
			const ready = page.waitForResponse(r => r.url().endsWith('/api/privacy'));
			await page.goto('/login');
			await ready;
			await page.evaluate(async ({ path, i }) => {
				const db = await import(path);
				const user = { site: 'https://demo.atlassian.net', user: { id: 'me' }, oauth: true, sessionId: 'device-' + i };
				await db.login(user);
				await db.use(user);
				db.verified('allow');
				await db.putIssues([{ key: 'DEMO-1' }]);
				await db.writeQueue([{ key: 'DEMO-1', body: 'Unsent' }]);
				await (await caches.open('jiro-files')).put('/copy', new Response('image'));
			}, { path, i });
			return page;
		}));
		const [first, second] = devices;
		const retained = { cached: 1, work: 1, picture: true };
		const cleaned = { cached: 0, work: 1, picture: false };
		for (const device of devices) expect(await inspect(device)).toEqual(retained);
		await instances[1].setOffline(true);
		await expect.poll(() => second.evaluate(() => navigator.onLine)).toBe(false);
		minimize = true;
		await first.evaluate(() => window.dispatchEvent(new Event('focus')));
		await expect.poll(() => inspect(first)).toEqual(cleaned);
		expect(await inspect(second)).toEqual(retained);
		await instances[1].setOffline(false);
		await expect.poll(() => inspect(second)).toEqual(cleaned);
		// Lift the simulated read barrier on both profiles. Hidden records would reappear.
		for (const device of devices) {
			await device.evaluate(async path => (await import(path)).verified('allow'), path);
			expect(await inspect(device)).toEqual(cleaned);
		}
	} finally {
		await Promise.all(instances.map(c => c.close()));
	}
});
