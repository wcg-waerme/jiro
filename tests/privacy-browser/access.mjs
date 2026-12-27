import assert from 'node:assert/strict';
import { activeWorker } from './profiles.mjs';

// Seed a persistent OAuth profile. Let a primary denial land while policy
// checks have suspended normal cache writes. Keep a control row throughout.
export async function checkAccess(page, net) {
	const issues = net.jira.issues;
	issues.length = 3;
	const created = new Date(Date.now() - 10_000).toISOString();
	for (const { fields } of issues) {
		fields.updated = created;
		fields.comment = { total: 1, comments: [{ id: '1', created, author: fields.reporter, body: 'Test reply' }] };
	}
	await page.goto('/login?oauth=finish', { waitUntil: 'commit' });
	await page.getByRole('button', { name: 'Inbox', exact: true }).click();
	const row = n => page.locator('#inbox [data-key="DEMO-' + n + '"]');
	await row(3).waitFor();
	await activeWorker(page);
	await net.settle(500);
	for (const [n, status] of [[1, 403], [2, 404]]) {
		await row(n).waitFor();
		const issue = issues[0];
		issue.fields.updated = new Date().toISOString();
		const arrived = Promise.withResolvers();
		const release = Promise.withResolvers();
		net.deny = { key: issue.key, status, arrived, release };
		const timeout = setTimeout(() => arrived.reject(new Error('Missing detail refresh')), 10000);
		try {
			await page.evaluate(() => window.dispatchEvent(new Event('online')));
			await arrived.promise;
			await page.evaluate(() => window.dispatchEvent(new Event('offline')));
		} finally {
			clearTimeout(timeout);
			release.resolve();
		}
		await row(n).waitFor({ state: 'detached' });
		assert(await row(3).isVisible());
		await net.settle();
		// The still-authorized control proves this is a real cache read.
		// No network result should be able to repair a failed local eviction.
		net.blockSearch = true;
		net.deny = undefined;
		await page.reload({ waitUntil: 'commit' });
		await row(3).waitFor();
		await net.settle();
		assert.equal(await row(n).count(), 0);
		assert.equal(await page.locator('#inbox [data-key]').count(), 3 - n);
		issues.shift();
		net.blockSearch = false;
	}
}
