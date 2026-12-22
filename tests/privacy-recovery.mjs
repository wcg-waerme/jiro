// Restore disposable snapshots without credentials. A stale snapshot must never
// replace an OAuth-only decision made later, even after every grant is erased.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { requiresOAuth, upgrade } from '../src/lib/server/upgrades.ts';
import { report } from '../src/lib/server/privacy.ts';
import { seal } from '../src/lib/server/seal.ts';

const dir = await mkdtemp(join(tmpdir(), 'jiro-restore-'));
const site = 'https://demo.atlassian.net';
const current = join(dir, 'upgrades.sqlite');
const old = join(dir, 'before.sqlite');
const grants = new DatabaseSync(':memory:');
const config = { site, key: crypto.randomUUID(), id: 'synthetic' };
const direct = globalThis.fetch;
try {
	upgrade(dir, site, 'first');
	const db = new DatabaseSync(current);
	db.prepare('VACUUM INTO ?').run(old);
	upgrade(dir, site, 'second');
	grants.exec('CREATE TABLE grants (handle TEXT PRIMARY KEY, expires INTEGER, data TEXT)');
	const grant = { site, account: 'second', session: crypto.randomUUID(), collected: Date.now() };
	grants.prepare('INSERT INTO grants VALUES (?, ?, ?)').run('test', Date.now() + 60000, await seal(JSON.stringify(grant), config.key));
	globalThis.fetch = async () => Response.json({ accounts: [{ accountId: 'second', status: 'closed' }] });
	await report(grants, config, async () => 'Bearer synthetic');
	assert.equal(grants.prepare('SELECT COUNT(*) n FROM grants').get().n, 0);
	assert.ok(requiresOAuth(dir, site, 'second'));
	// Restore drill: reconcile into the staged snapshot with the most recent trusted database.
	const staged = new DatabaseSync(old);
	assert.equal(staged.prepare('SELECT COUNT(*) n FROM upgrades').get().n, 1);
	staged.prepare('ATTACH DATABASE ? AS recent').run(current);
	staged.exec('INSERT OR IGNORE INTO main.upgrades SELECT identity FROM recent.upgrades');
	staged.exec('DETACH DATABASE recent');
	assert.deepEqual(staged.prepare('SELECT identity FROM upgrades ORDER BY identity').all(),
		db.prepare('SELECT identity FROM upgrades ORDER BY identity').all());
	assert.equal(staged.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
	assert.equal(staged.prepare("SELECT COUNT(*) n FROM sqlite_schema WHERE name = 'grants'").get().n, 0);
	staged.close();
	db.close();
	console.log('Synthetic restore preserves both migration decisions after erasure.');
} finally {
	globalThis.fetch = direct;
	grants.close();
	await rm(dir, { recursive: true, force: true });
}
