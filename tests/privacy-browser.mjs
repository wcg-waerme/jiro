// After bun run build, run node tests/privacy-browser.mjs [chromium|webkit] [allow|minimize|profiles|access|visibility] [runs].
// Synthetic loopback fixture. Measures actual network response bodies, including the shell and
// worker, through the end of each burst. Ready times exclude that settling period.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, webkit } from '@playwright/test';
import { activeWorker, profiles } from './privacy-browser/profiles.mjs';
import { serve } from './privacy-browser/provider.mjs';

for (const name of Object.keys(process.env)) if (name.startsWith('JIRO_') || name === 'ORIGIN') delete process.env[name];
process.env.JIRO_READONLY = '1';
process.env.JIRO_HOSTS = 'allowed.invalid';
const { handler } = await import('../build/handler.js');
const [engine = 'chromium', mode = 'minimize', runs = '3'] = process.argv.slice(2);
assert(['chromium', 'webkit'].includes(engine) && ['allow', 'minimize', 'profiles', 'access', 'visibility'].includes(mode));
assert(Number.isInteger(+runs) && +runs > 0);
const median = values => {
	const sorted = values.sort((a, b) => a - b);
	const mid = Math.floor(values.length / 2);
	return values.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const samples = [];
for (let i = 0; i < (['profiles', 'access', 'visibility'].includes(mode) ? 1 : +runs); i++) {
	const profile = await mkdtemp(join(tmpdir(), 'jiro-privacy-'));
	let browser, net;
	try {
		net = await serve(handler, mode === 'minimize' || mode === 'visibility');
		// WebKit on macOS can share OPFS across persistent Playwright profiles.
		// Keep the second device on its own origin, including its offline restart.
		const second = engine === 'webkit' && mode === 'profiles' ? await net.listen() : net.baseURL;
		const launch = name => ({ chromium, webkit })[engine].launchPersistentContext(join(profile, name), {
			baseURL: name === 'second' ? second : net.baseURL, serviceWorkers: 'allow', reducedMotion: 'reduce',
			proxy: { server: 'http://127.0.0.1:9', bypass: '127.0.0.1' }
		});
		if (mode === 'profiles') {
			await profiles(net, launch);
			console.log(engine + ' passed two persistent profiles, offline worker shell, image cleanup and draft recovery');
			break;
		}
		browser = await launch('single');
		const page = browser.pages()[0] ?? await browser.newPage();
		page.setDefaultTimeout(10000);
		if (mode === 'visibility') {
			const { checkVisibility } = await import('./privacy-browser/visibility.mjs');
			await checkVisibility(page, net);
			console.log(engine + ' passed comment visibility changes without an issue timestamp change');
			break;
		}
		if (mode === 'access') {
			const { checkAccess } = await import('./privacy-browser/access.mjs');
			await checkAccess(page, net);
			console.log(engine + ' passed 403 and 404 during suspended writes and a restart without fresh lists');
			break;
		}
		const row = 'main button[data-key="DEMO-1"]';
		const ready = (summary = '') => page.waitForFunction(([selector, value]) => {
			const el = document.querySelector(selector);
			return !!el?.offsetWidth && !el.disabled && el.textContent.includes(value);
		}, [row, summary]);
		const sample = {};
		async function measure(name, task) {
			net.calls = [];
			const start = performance.now();
			await task();
			const ms = Math.round(performance.now() - start);
			await net.settle(500); // include the 400ms adjacent issue prefetch in its originating action
			const count = flag => net.calls.filter(r => r[flag]).length;
			const jira = net.calls.filter(r => r.jira);
			const durations = jira.map(r => r.ms).filter(Number.isFinite);
			const bytes = calls => calls.reduce((sum, r) => sum + r.bytes, 0);
			sample[name] = { ms, requests: net.calls.length, bytes: bytes(net.calls),
				jira: jira.length, jiraBytes: bytes(jira), jiraCompleted: durations.length,
				jiraServerMedianMs: durations.length ? Math.round(median(durations) * 10) / 10 : 0,
				issueReads: count('issue'), policy: count('policy'), identity: count('identity') };
		}
		await measure('cold', async () => {
			await page.goto('/login?oauth=finish', { waitUntil: 'commit' });
			await page.waitForURL(/\/$/, { waitUntil: 'commit' });
			await ready();
		});
		await activeWorker(page);
		await measure('reload', async () => {
			await page.reload({ waitUntil: 'commit' });
			await ready();
		});
		assert(await page.evaluate(() => !!navigator.serviceWorker.controller), 'Missing active worker');
		const update = (summary, number) => Object.assign(net.jira.issues[0].fields, {
			summary, updated: new Date(Date.UTC(2027, 0, number)).toISOString()
		});
		// A stale row cannot satisfy the return measurement. Wait for a new title.
		update('After background', 1);
		await measure('foreground', async () => {
			await page.evaluate(() => {
				document.dispatchEvent(new Event('visibilitychange'));
				window.dispatchEvent(new Event('focus'));
			});
			await ready('After background');
		});
		// Detail-only work can shift from startup to the first interactive open.
		const next = page.getByRole('button', { name: 'Next issue', exact: true });
		await measure('open', async () => {
			await page.locator(row).click();
			await next.waitFor();
			await page.waitForFunction(() => document.querySelector('aside textarea')?.value === 'After background');
		});
		await measure('switch', async () => {
			await next.click();
			await page.waitForFunction(() => location.pathname.endsWith('/DEMO-2') &&
				document.querySelector('aside textarea')?.value === 'Export report as CSV');
		});
		await page.getByRole('button', { name: 'Back to list', exact: true }).click();
		await ready();
		await net.settle(500);
		net.offline = true;
		await page.evaluate(() => window.dispatchEvent(new Event('offline')));
		assert(await page.evaluate(() => fetch('/api/privacy', { cache: 'no-store' }).then(r => !r.ok, () => true)),
			'Loopback API still reachable during network loss');
		update('After offline', 2);
		net.offline = false;
		await measure('reconnect', async () => {
			await page.evaluate(() => window.dispatchEvent(new Event('online')));
			await ready('After offline');
		});
		samples.push(sample);
	} finally {
		net?.close();
		try { await browser?.close(); } finally { await rm(profile, { recursive: true, force: true }); }
	}
}
if (samples.length) {
	const summary = {};
	for (const [test, row] of Object.entries(samples[0])) {
		summary[test] = Object.fromEntries(Object.keys(row).map(k => [k, median(samples.map(sample => sample[test][k]))]));
	}
	console.log(JSON.stringify({ engine, mode, runs: +runs, summary }));
}
