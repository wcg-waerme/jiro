import assert from 'node:assert/strict';
import { expect } from '@playwright/test';
import { probe, site } from './provider.mjs';

// A second issue has an existing structured draft that was never opened this run.
const slot = 'jiro.drafts.' + JSON.stringify([site, 'me']) + '.DEMO-2';
const mention = attrs => ({ type: 'doc', content: [{ type: 'paragraph', content: [
	{ type: 'text', text: 'Keep my note' }, { type: 'mention', attrs }
] }] });
const before = mention({ id: 'B', text: '@Old name', avatarUrl: 'https://example.invalid/avatar' });
const after = mention({ id: 'B' });
const draftAtRest = page => page.evaluate(key => JSON.parse(localStorage.getItem(key)), slot);

const present = page => page.evaluate(async src => !!await caches.match(src), probe);
export async function activeWorker(page) {
	await expect.poll(() => page.evaluate(async () => !!(await navigator.serviceWorker.getRegistration())?.active)).toBe(true);
}

async function image(page, cached) {
	await page.evaluate(async src => {
		const image = new Image();
		image.src = src;
		await image.decode();
	}, cached ? probe : probe + '?jiro-retry=1');
	if (cached) await expect.poll(() => present(page)).toBe(true);
	else assert.equal(await present(page), false);
}

// A second installation cannot be cleaned while absent. Check the real worker's
// cache after the first reconnect, then cold-start the other installation offline.
export async function profiles(net, launch) {
	const row = 'main button[data-key="DEMO-1"]';
	const editor = 'aside form .tiptap';
	async function prepare(browser, draft) {
		const page = browser.pages()[0] ?? await browser.newPage();
		page.setDefaultTimeout(10000);
		await page.goto('/login?oauth=finish', { waitUntil: 'commit' });
		await page.locator(row).waitFor();
		await activeWorker(page);
		// Finish the initial activation and downloads before exercising a controlled reload.
		await net.settle();
		await page.reload({ waitUntil: 'commit' });
		await page.locator(row).click();
		await page.locator(editor).fill(draft);
		await page.getByRole('button', { name: 'Back to list', exact: true }).click();
		await page.locator(row).waitFor();
		assert(await page.evaluate(() => !!navigator.serviceWorker.controller));
		await page.evaluate(([key, value]) => localStorage.setItem(key, JSON.stringify(value)), [slot, before]);
		await image(page, true);
		return page;
	}
	async function verify(page, draft) {
		await expect.poll(() => present(page)).toBe(false);
		await expect.poll(() => draftAtRest(page)).toEqual(after);
		await page.locator(row).click();
		await page.waitForFunction(([selector, text]) => document.querySelector(selector)?.textContent === text, [editor, draft]);
		// A viewer retry exercises the worker without reusing the decoded image in memory.
		const offset = net.calls.length;
		await image(page, false);
		await net.settle();
		assert(net.calls.slice(offset).some(call => call.path === probe && call.workerImage));
		assert(!await present(page));
	}
	const first = await launch('first');
	let second;
	try {
		const active = await prepare(first, 'First unsent draft');
		second = await launch('second');
		// Independent browser profiles must not share the SQLite backing files.
		const other = second.pages()[0] ?? await second.newPage();
		await other.goto('/api/privacy');
		const marker = await active.evaluate(async () => {
			const name = crypto.randomUUID();
			await (await navigator.storage.getDirectory()).getFileHandle(name, { create: true });
			return name;
		});
		try {
			const shared = await other.evaluate(async name => {
				for await (const key of (await navigator.storage.getDirectory()).keys()) if (key === name) return true;
				return false;
			}, marker);
			assert(!shared, 'Test profiles share the same origin-private file system');
		} finally {
			await active.evaluate(async name => (await navigator.storage.getDirectory()).removeEntry(name), marker);
		}
		await prepare(second, 'Second unsent draft');
		await net.settle();
		await second.close();
		net.minimize = true;
		await active.evaluate(() => window.dispatchEvent(new Event('online')));
		await verify(active, 'First unsent draft');
		net.offline = true;
		second = await launch('second');
		const returning = second.pages()[0] ?? await second.newPage();
		returning.setDefaultTimeout(10000);
		await returning.goto('/', { waitUntil: 'domcontentloaded' });
		await returning.getByRole('heading', { name: 'My issues' }).waitFor();
		assert(await returning.evaluate(async src => !!navigator.serviceWorker.controller && !!await caches.match(src), probe));
		assert.equal(await returning.locator(row).count(), 0, 'Unknown policy must not expose old tickets');
		assert.deepEqual(await draftAtRest(returning), before);
		net.offline = false;
		await returning.evaluate(() => window.dispatchEvent(new Event('online')));
		await verify(returning, 'Second unsent draft');
		net.minimize = false;
		await returning.reload({ waitUntil: 'commit' });
		await returning.locator(editor).waitFor();
		assert.deepEqual(await draftAtRest(returning), after);
		assert.equal(net.jira.writes.filter(w => w.path.endsWith('/comment')).length, 0);
	} finally {
		await Promise.all([first.close(), second?.close()]);
	}
}
