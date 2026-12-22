// Restore disposable snapshots without credentials. A stale snapshot must never
// replace an OAuth-only decision made later, even after every grant is erased.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { requiresOAuth, upgrade } from '../src/lib/server/upgrades.ts';
import { captureRegister, stageRegister } from '../src/lib/server/privacy-recovery.ts';
import { prepareSubject, report, tag } from '../src/lib/server/privacy.ts';
import { seal, unseal } from '../src/lib/server/seal.ts';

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

// Restore only a reconciled register, even if a credential is present in the source.
const source = new DatabaseSync(':memory:');
const target = new DatabaseSync(':memory:');
try {
	const now = Date.now();
	const old = now - 31 * 86400000;
	source.exec('CREATE TABLE grants (handle TEXT PRIMARY KEY, expires INTEGER, data TEXT)');
	const credential = await seal(JSON.stringify({ account: 'retained', session: 'never-export', site, collected: old }), config.key);
	source.prepare("INSERT INTO grants VALUES ('handle', ?, ?)").run(now + 60000, credential);
	(await prepareSubject(source, config, 'erased-after-capture', old))();
	globalThis.fetch = async () => new Response(null, { status: 204 });
	await report(source, { ...config, reporter: 'retained' }, async () => 'Bearer synthetic');
	const retry = now + 120000;
	source.prepare("INSERT INTO privacy (tag, due) VALUES ('retry', ?)").run(retry);
	const blob = await captureRegister(source, config);
	assert.ok(blob.startsWith('v1.') && !blob.includes('retained') && !blob.includes('never-export'));
	const id = tag(config, 'retained');
	const decisions = key => key === id ? 'retain' : key === tag(config, 'erased-after-capture') ? 'erase' : undefined;
	for (const other of [{ id: 'other' }, { site: 'https://other.atlassian.net' }, { key: '' }])
		await assert.rejects(stageRegister(target, { ...config, ...other }, blob, decisions));
	await assert.rejects(stageRegister(target, config, blob.slice(0, -8), decisions));
	await assert.rejects(stageRegister(target, config, blob, key => key === id ? 'retain' : undefined));
	assert.equal(target.prepare('SELECT COUNT(*) n FROM sqlite_schema').get().n, 0);
	await stageRegister(target, config, blob, decisions);
	await assert.rejects(stageRegister(target, config, blob, decisions));
	const rows = target.prepare('SELECT * FROM privacy_subjects').all();
	assert.equal(rows.length, 1);
	assert.equal(rows[0].oldest, old);
	assert.ok(rows[0].inactive >= now);
	assert.equal(rows[0].tag, id);
	assert.deepEqual(JSON.parse(await unseal(rows[0].data, config.key)), { account: 'retained' });
	assert.equal(target.prepare("SELECT due FROM privacy WHERE tag = 'retry'").get().due, retry);
	assert.equal(target.prepare('SELECT COUNT(*) n FROM privacy').get().n, 2);
	assert.deepEqual(target.prepare('SELECT * FROM privacy WHERE tag = ?').get(id), source.prepare('SELECT * FROM privacy WHERE tag = ?').get(id));
	assert.equal(target.prepare("SELECT COUNT(*) n FROM sqlite_schema WHERE name = 'grants'").get().n, 0);
	assert.equal(target.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
	source.prepare('UPDATE privacy_subjects SET data = ? WHERE tag = ?').run(credential, id);
	await assert.rejects(captureRegister(source, config));
	console.log('Isolated register restored without grants and reconciled against later erasure.');
} finally {
	globalThis.fetch = direct;
	source.close();
	target.close();
}
