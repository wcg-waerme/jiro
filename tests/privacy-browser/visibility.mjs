import assert from 'node:assert/strict';

export async function checkVisibility(page, net) {
	const issues = net.jira.issues;
	issues.length = 3;
	const created = new Date(Date.now() - 10_000).toISOString();
	for (const { fields } of issues) {
		fields.updated = created;
		fields.comment = { total: 1, comments: [{ id: '1', created, author: fields.reporter, body: 'Public reply' }] };
	}
	const { fields } = issues[0];
	fields.project.projectTypeKey = 'service_desk';
	const note = { ...fields.comment.comments[0], jsdPublic: false, body: '[~accountid:me] Confidential sample' };
	fields.comment.comments = [note];
	await page.goto('/login?oauth=finish', { waitUntil: 'commit' });
	await page.getByRole('button', { name: 'Inbox', exact: true }).click();
	const row = n => page.locator('#inbox [data-key="DEMO-' + n + '"]');
	await row(1).waitFor();
	await row(3).waitFor();
	await net.settle(500);
	assert.match(await row(1).innerText(), /Confidential sample/);
	// A tab can receive both events. Withhold the preview even while
	// the login probe is stalled, then restore it on positive evidence.
	net.calls = [];
	const release = Promise.withResolvers();
	net.holdPolicy = release.promise;
	try {
		await page.evaluate(() => {
			document.dispatchEvent(new Event('visibilitychange'));
			window.dispatchEvent(new Event('focus'));
		});
		await row(1).waitFor({ state: 'detached', timeout: 2000 });
		assert(await row(3).isVisible());
	} finally {
		net.holdPolicy = undefined;
		release.resolve();
	}
	await row(1).waitFor();
	await net.settle(500);
	assert.match(await row(1).innerText(), /Confidential sample/);
	assert.equal(net.calls.filter(call => call.issue).length, 1, 'One detail read across both return events');

	// Jira still returns the issue and the same updated timestamp.
	fields.comment = { total: 0, comments: [] };
	net.calls = [];
	await page.evaluate(() => window.dispatchEvent(new Event('online')));
	await net.settle(500);
	assert.equal(await row(1).count(), 0, 'Access changed without modifying the issue');
	assert(await row(2).isVisible());
	assert.equal(net.calls.filter(call => call.issue).length, 1, 'Only the sensitive issue needs a new detail read');
}
