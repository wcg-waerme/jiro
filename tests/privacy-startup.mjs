import { bindInventory, ensureSchedule, inventory, requireInventory } from '../src/lib/server/privacy.ts';
// Exercise the built Node adapter's startup hook with synthetic persisted sessions.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { seal } from '../src/lib/server/seal.ts';

const dir = await mkdtemp(join(tmpdir(), 'jiro-privacy-'));
const key = crypto.randomUUID();
const site = 'https://demo.atlassian.net';
const access = crypto.randomUUID();
const refresh = crypto.randomUUID();
const now = Date.now();
delete process.env.JIRO_PRIVACY_REPORTER_ACCOUNT;
delete process.env.JIRO_PRIVACY_INVENTORY;
delete process.env.JIRO_REPORT_ALERT_URL;
Object.assign(process.env, {
	ORIGIN: 'https://app.example.org', JIRO_OAUTH_SITE: site, JIRO_HOSTS: 'demo.atlassian.net',
	JIRO_DATA_DIR: dir, JIRO_SECRET: key, JIRO_OAUTH_CLIENT_ID: 'test',
	JIRO_OAUTH_CLIENT_SECRET: crypto.randomUUID(), JIRO_PRIVACY_REPORTING: '1',
	JIRO_PRIVACY_ALERT_URL: 'https://alerts.example.invalid/only', JIRO_PRIVACY_ALERT_TOKEN: crypto.randomUUID(),
	JIRO_PRIVACY_ALERT_RECIPIENT: 'operator@example.invalid'
});
const db = new DatabaseSync(join(dir, 'grants.sqlite'));
const direct = fetch;
let server;
try {
	db.exec('CREATE TABLE grants (handle TEXT PRIMARY KEY, expires INTEGER NOT NULL, data TEXT NOT NULL) STRICT');
	const grant = { site, account: 'synthetic', session: crypto.randomUUID(), cloud: crypto.randomUUID(),
		collected: now - 60_000, access: crypto.randomUUID(), refresh, expires: now - 1 };
	db.prepare('INSERT INTO grants VALUES (?, ?, ?)').run(crypto.randomUUID(), now + 86_400_000, await seal(JSON.stringify(grant), key));
	const client = { site, key, id: 'test' };
	assert.throws(() => requireInventory(db, client));
	ensureSchedule(db);
	await inventory(db, client, now);
	bindInventory(db, client);
	assert.throws(() => requireInventory(db, { ...client, id: 'other' }));
	requireInventory(db, client);
	let sent = 0, renewed = 0;
	const alerts = [];
	globalThis.fetch = async (url, init) => {
		if (String(url) === process.env.JIRO_PRIVACY_ALERT_URL) {
			assert.equal(init.headers.Authorization === 'Bearer ' + process.env.JIRO_PRIVACY_ALERT_TOKEN, true);
			assert.ok(init.headers['Idempotency-Key']);
			alerts.push(JSON.parse(init.body));
			return new Response(null, { status: 204 });
		}
		if (url === 'https://auth.atlassian.com/oauth/token') {
			const body = JSON.parse(init.body);
			assert.equal(body.grant_type, 'refresh_token');
			assert.equal(body.refresh_token === refresh, true);
			renewed++;
			return Response.json({ access_token: access, refresh_token: crypto.randomUUID(), expires_in: 3600 });
		}
		assert.equal(url, 'https://api.atlassian.com/app/report-accounts/');
		assert.equal(init.headers.Authorization === 'Bearer ' + access, true);
		assert.deepEqual(JSON.parse(init.body).accounts, [{ accountId: 'synthetic', updatedAt: new Date(grant.collected).toISOString() }]);
		sent++;
		return Response.json({ accounts: [{ accountId: 'synthetic', status: 'updated' }] });
	};
	const { handler } = await import('../build/handler.js');
	server = createServer(handler).listen(0, '127.0.0.1');
	await once(server, 'listening');
	for (let i = 0; i < 100 && db.prepare('SELECT 1 FROM grants').get(); i++)
		await new Promise(resolve => setTimeout(resolve, 20));
	assert.equal(sent, 1);
	assert.equal(renewed, 1);
	assert.equal(db.prepare('SELECT COUNT(*) AS n FROM grants').get().n, 0);
	assert.equal(db.prepare('SELECT COUNT(*) AS n FROM privacy_attempts').get().n, 0);
	assert.ok(db.prepare('SELECT due FROM privacy').get().due > now);
	const probe = () => direct('http://127.0.0.1:' + server.address().port + '/api/health/privacy', { redirect: 'error' });
	const healthy = await probe();
	assert.equal(healthy.status, 204);
	assert.deepEqual(alerts, [{
		source: 'jiro.privacy.settings', state: 'unavailable', reason: 'review',
		recipient: process.env.JIRO_PRIVACY_ALERT_RECIPIENT
	}]);
	assert.equal(healthy.headers.get('cache-control'), 'no-store');
	assert.equal(await healthy.text(), '');
	delete process.env.JIRO_PRIVACY_ALERT_TOKEN;
	assert.equal((await probe()).status, 503);
	delete process.env.JIRO_PRIVACY_REPORTING;
	const disabled = await probe();
	assert.equal(disabled.status, 404);
	assert.equal(await disabled.text(), '');
	console.log('Built reporting hook verified with a synthetic provider.');
} finally {
	globalThis.fetch = direct;
	server?.close();
	db.close();
	await rm(dir, { recursive: true, force: true });
}
