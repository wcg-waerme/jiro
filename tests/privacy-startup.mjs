// Exercise the built Node adapter's startup hook with synthetic persisted sessions.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { seal } from '../src/lib/server/seal.ts';

const dir = await mkdtemp(join(tmpdir(), 'jiro-privacy-'));
const key = crypto.randomUUID();
const site = 'https://demo.atlassian.net';
const access = crypto.randomUUID();
const now = Date.now();
Object.assign(process.env, {
	ORIGIN: 'https://app.example.org', JIRO_OAUTH_SITE: site, JIRO_HOSTS: 'demo.atlassian.net',
	JIRO_DATA_DIR: dir, JIRO_SECRET: key, JIRO_OAUTH_CLIENT_ID: 'test',
	JIRO_OAUTH_CLIENT_SECRET: crypto.randomUUID(), JIRO_PRIVACY_REPORTING: '1'
});
const db = new DatabaseSync(join(dir, 'grants.sqlite'));
const direct = fetch;
try {
	db.exec('CREATE TABLE grants (handle TEXT PRIMARY KEY, expires INTEGER NOT NULL, data TEXT NOT NULL) STRICT');
	const grant = { site, account: 'synthetic', session: crypto.randomUUID(), cloud: crypto.randomUUID(),
		collected: now, access, refresh: crypto.randomUUID(), expires: now + 600_000 };
	db.prepare('INSERT INTO grants VALUES (?, ?, ?)').run(crypto.randomUUID(), now + 86_400_000, await seal(JSON.stringify(grant), key));
	let sent = false;
	globalThis.fetch = async (url, init) => {
		assert.equal(url, 'https://api.atlassian.com/app/report-accounts/');
		assert.equal(init.headers.Authorization === 'Bearer ' + access, true);
		assert.deepEqual(JSON.parse(init.body).accounts, [{ accountId: 'synthetic', updatedAt: new Date(now).toISOString() }]);
		sent = true;
		return Response.json({ accounts: [{ accountId: 'synthetic', status: 'updated' }] });
	};
	await import('../build/handler.js');
	for (let i = 0; i < 100 && db.prepare('SELECT 1 FROM grants').get(); i++)
		await new Promise(resolve => setTimeout(resolve, 20));
	assert.ok(sent);
	assert.equal(db.prepare('SELECT COUNT(*) AS n FROM grants').get().n, 0);
	assert.ok(db.prepare('SELECT due FROM privacy').get().due > now);
	console.log('Built reporting hook verified with a synthetic provider.');
} finally {
	globalThis.fetch = direct;
	db.close();
	await rm(dir, { recursive: true, force: true });
}
