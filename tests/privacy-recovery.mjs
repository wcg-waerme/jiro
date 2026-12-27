import { touchSettings, settingsDue, settingsFollowup, acknowledgeFollowup, acknowledgeSettings, forgetSettings } from '../src/lib/server/preference-review.ts';
// Node 24, real SQLite files, synthetic bindings, no provider connection.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { requiresOAuth, upgrade } from '../src/lib/server/upgrades.ts';
import { capture, fingerprint, reconcile, stage } from '../src/lib/server/privacy-recovery.ts';
import { ensureUpgrades, ensureViews } from '../src/lib/server/recovery-catalog.ts';
import { privacyMonitor } from '../src/lib/server/report-health.ts';
import { bindInventory, ensureSchedule, inventory, prepareSubject, report, tag } from '../src/lib/server/privacy.ts';
import { seal, unseal } from '../src/lib/server/seal.ts';

const c = { site: 'https://demo.atlassian.net', key: crypto.randomUUID(), id: 'synthetic' };
const day = 86_400_000;

function isolated(t) {
	const dir = mkdtempSync(join(tmpdir(), 'jiro-restore-'));
	const opened = [];
	const db = (folder, name) => {
		const value = new DatabaseSync(join(folder, name + '.sqlite'));
		opened.push(value);
		return value;
	};
	t.after(() => {
		for (const value of opened) value.close();
		rmSync(dir, { recursive: true, force: true });
	});
	const run = (status, args, expected) => {
		const result = spawnSync(process.execPath, ['src/lib/server/privacy-checkpoint.ts', ...args], {
			env: { JIRO_DATA_DIR: args[0] === 'stage' ? undefined : dir, JIRO_OAUTH_SITE: c.site, JIRO_OAUTH_CLIENT_ID: c.id, JIRO_SECRET: c.key,
				JIRO_RECOVERY_DIGEST: expected },
			encoding: 'utf8'
		});
		assert.equal(result.status, status);
		assert.doesNotMatch(result.stdout + result.stderr, /sensitive|never-export|synthetic|atlassian|\.sqlite/i);
		return result.stdout.trim() ? JSON.parse(result.stdout) : {};
	};
	return { dir, db, run };
}

test('the checkpoint encoder preserves the cookie byte format', async () => {
	const text = JSON.stringify({ site: c.site, profile: 'áé' });
	const encoded = await seal(text, c.key);
	const bytes = Buffer.from(encoded.slice(3), 'base64url');
	const legacy = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
	assert.equal(encoded, 'v1.' + legacy);
	assert.equal(await unseal('v1.' + legacy, c.key), text);
});

test('view preflight counts incompatible hidden rows without mutating files or disclosing criteria', t => {
	const { dir, db, run } = isolated(t);
	run(1, ['check-views']);
	assert.deepEqual(readdirSync(dir), []);
	const views = db(dir, 'views');
	views.exec('CREATE TABLE views (cloud TEXT, id TEXT, symbol TEXT NOT NULL, revision TEXT NOT NULL, PRIMARY KEY (cloud,id)) STRICT');
	const cloud = crypto.randomUUID();
	views.prepare('INSERT INTO views VALUES (?,?,?,?)').run(cloud, '1', 'Rocket', crypto.randomUUID());
	assert.equal(run(0, ['check-views']).total, 1);
	assert.equal(views.prepare('PRAGMA table_info(views)').all().length, 4);
	ensureViews(views);
	const insert = views.prepare('INSERT INTO views VALUES (?,?,?,?,?)');
	insert.run(cloud, '2', '', crypto.randomUUID(), '{"facets":["l:sensitive"]}');
	insert.run(cloud, '3', 'People', crypto.randomUUID(), '{"facets":["t:sensitive"]}');
	insert.run(cloud, '4', '', crypto.randomUUID(), '{"facets":["s:123","c:Done"]}');
	insert.run(cloud, '5', 'Target', crypto.randomUUID(), '{bad');
	const before = readFileSync(join(dir, 'views.sqlite'));
	assert.deepEqual(run(2, ['check-views']), { total: 5, hidden: 2, blocked: 2, hiddenBlocked: 1, invalid: 1 });
	assert.deepEqual(readFileSync(join(dir, 'views.sqlite')), before);
});

test('local inventory can be recovered before reporting, retaining an already overdue review', async t => {
	const { dir, db } = isolated(t);
	const now = Date.now(), collected = now - 60 * day;
	const grants = db(dir, 'grants');
	grants.exec('CREATE TABLE grants (handle TEXT PRIMARY KEY, expires INTEGER NOT NULL, data TEXT NOT NULL) STRICT');
	ensureViews(db(dir, 'views'));
	ensureUpgrades(db(dir, 'upgrades'));
	ensureSchedule(grants);
	const grant = { site: c.site, account: 'inactive', collected, session: crypto.randomUUID() };
	grants.prepare('INSERT INTO grants VALUES (?,?,?)').run('gone', now - 32 * day, await seal(JSON.stringify(grant), c.key));
	await inventory(grants, c, now - 31 * day);
	await assert.rejects(capture(dir, c));
	bindInventory(grants, c);
	const id = tag(c, 'inactive');
	assert.ok(settingsDue(grants, now)); // Imported without activity history.
	acknowledgeSettings(grants, id, 0, now - 91 * day);
	const base = await capture(dir, c);
	let alertId;
	await privacyMonitor((_, id) => { alertId = id; return false; })('temporary', grants);
	const delta = await reconcile(dir, c, base);
	const to = join(dir, 'isolated');
	assert.deepEqual(await stage(to, c, base, delta, fingerprint(delta)), { views: 0, upgrades: 0, subjects: 1, schedules: 0 });
	const restored = db(to, 'grants');
	restored.exec('CREATE TABLE grants (handle TEXT PRIMARY KEY, expires INTEGER NOT NULL, data TEXT NOT NULL) STRICT');
	assert.equal((await inventory(restored, c, now)).review, true);
	assert.equal(restored.prepare('SELECT oldest FROM privacy_subjects').get().oldest, collected);
	assert.ok(settingsDue(restored, now));
	const alerts = [];
	await privacyMonitor((e, id) => alerts.push([e.reason, id]))('ok', restored);
	assert.deepEqual(alerts.map(a => a[0]), ['temporary', 'ok']);
	assert.equal(alerts[0][1], alertId);
	restored.exec('DELETE FROM privacy_subjects; DELETE FROM privacy_settings');
	await capture(to, c);
	await assert.rejects(capture(to, { ...c, id: 'another' }));
});

test('inactivity review survives late returns and erasure, rejecting stale approvals', t => {
	const { dir, db } = isolated(t);
	const store = db(dir, 'grants');
	const first = Math.floor(Date.now() / day) * day - 200 * day;
	const due = first + 90 * day;
	touchSettings(store, 'a', first);
	touchSettings(store, 'b', due - day);
	assert.equal(settingsDue(store, due - 1), false);
	assert.equal(settingsDue(store, due), true);
	touchSettings(store, 'a', due + day);
	assert.equal(settingsDue(store, due + day), true);
	assert.throws(() => acknowledgeSettings(store, 'a', first, due + day));
	acknowledgeSettings(store, 'a', due + day, due + day);
	assert.equal(settingsDue(store, due + day), false);
	assert.ok(settingsDue(store, due + 89 * day));
	forgetSettings(store, 'b', due + 89 * day);
	const firstRevision = settingsFollowup(store);
	assert.ok(firstRevision);
	assert.ok(settingsDue(store, due + 89 * day));
	touchSettings(store, 'c', due + 89 * day);
	forgetSettings(store, 'c', due + 89 * day);
	assert.equal(settingsFollowup(store), firstRevision); // No new review for a current subject.
	forgetSettings(store, 'a', due + 91 * day);
	const current = settingsFollowup(store);
	assert.ok(current);
	assert.notEqual(current, firstRevision);
	assert.throws(() => acknowledgeFollowup(store, firstRevision));
	assert.equal(settingsFollowup(store), current);
	acknowledgeFollowup(store, current);
	assert.equal(settingsDue(store, due + 91 * day), false);
	assert.throws(() => acknowledgeFollowup(store, current));
});

test('offline acknowledgement is bound to the installation and the reviewed revision', async t => {
	const { dir, db } = isolated(t);
	const run = (status, args, client = c.id) => {
		const result = spawnSync(process.execPath, ['src/lib/server/privacy-followup.ts', ...args], {
			env: { JIRO_DATA_DIR: dir, JIRO_OAUTH_SITE: c.site, JIRO_OAUTH_CLIENT_ID: client, JIRO_SECRET: c.key },
			encoding: 'utf8'
		});
		assert.equal(result.status, status);
		assert.doesNotMatch(result.stdout + result.stderr, /account|synthetic|atlassian|\.sqlite/i);
		if (!status) return JSON.parse(result.stdout);
	};
	run(1, ['status']);
	assert.deepEqual(readdirSync(dir), []);
	const grants = db(dir, 'grants');
	grants.exec('CREATE TABLE grants (handle TEXT PRIMARY KEY, expires INTEGER NOT NULL, data TEXT NOT NULL) STRICT');
	ensureSchedule(grants);
	(await prepareSubject(grants, c, 'account', Date.now()))();
	await inventory(grants, c, Date.now());
	bindInventory(grants, c);
	const stale = crypto.randomUUID();
	const status = {
		revision: null, enrolled: 1, due: 1, nextScheduled: null, unknownAge: 0,
		openAttempts: 0, backoff: false, settingsReviews: 1
	};
	assert.deepEqual(run(0, ['status']), status);
	const future = Date.now() + day;
	grants.prepare('INSERT INTO privacy (tag, due) VALUES (?, ?), (?, ?)').run(tag(c, 'account'), future, 'retry', future);
	assert.deepEqual(run(0, ['status']), {
		...status, due: 0, nextScheduled: new Date(future).toISOString(), backoff: true
	});
	grants.exec('DELETE FROM privacy_subjects');
	forgetSettings(grants, tag(c, 'account'), Date.now());
	const revision = settingsFollowup(grants);
	assert.ok(revision);
	touchSettings(grants, tag(c, 'other'), Date.now() - 91 * day);
	assert.deepEqual(run(0, ['status']), { ...status, enrolled: 0, due: 0, backoff: true, revision });
	run(1, ['acknowledge', stale]);
	run(1, ['acknowledge', revision], 'other');
	assert.equal(settingsFollowup(grants), revision);
	assert.deepEqual(run(0, ['acknowledge', revision]), { revision: null });
	assert.ok(settingsDue(grants)); // Another subject still needs a review.
	run(1, ['acknowledge', revision]);
	assert.deepEqual(run(0, ['status']), { ...status, enrolled: 0, due: 0, backoff: true });
});

test('legacy checkpoints restore without a reminder but cannot clear a newer one', async t => {
	const { dir, db } = isolated(t);
	const grants = db(dir, 'grants');
	grants.exec('CREATE TABLE grants (handle TEXT PRIMARY KEY, expires INTEGER NOT NULL, data TEXT NOT NULL) STRICT');
	ensureViews(db(dir, 'views'));
	ensureUpgrades(db(dir, 'upgrades'));
	ensureSchedule(grants);
	await inventory(grants, c, Date.now());
	bindInventory(grants, c);
	touchSettings(grants, 'a', Date.now() - 91 * day);
	forgetSettings(grants, 'a');
	const pending = await capture(dir, c);
	acknowledgeFollowup(grants, settingsFollowup(grants));
	const confirmed = await reconcile(dir, c, pending);
	const cleared = join(dir, 'cleared');
	await stage(cleared, c, pending, confirmed, fingerprint(confirmed));
	assert.equal(settingsFollowup(db(cleared, 'grants')), null);
	grants.exec('DROP TABLE privacy_settings_followup');
	await assert.rejects(reconcile(dir, c, pending));
	const base = await capture(dir, c);
	const delta = await reconcile(dir, c, base);
	const legacy = join(dir, 'legacy');
	await stage(legacy, c, base, delta, fingerprint(delta));
	assert.equal(settingsFollowup(db(legacy, 'grants')), null);
});

test('restore applies an independently pinned final inventory and preserves migration decisions', async t => {
	const { dir, db, run } = isolated(t);
	const base = join(dir, 'base.sealed'), delta = join(dir, 'delta.sealed'), target = join(dir, 'staged');
	const grants = db(dir, 'grants');
	grants.exec('CREATE TABLE grants (handle TEXT PRIMARY KEY, expires INTEGER NOT NULL, data TEXT NOT NULL) STRICT');
	const views = db(dir, 'views');
	ensureViews(views);
	const cloud = crypto.randomUUID();
	const insert = views.prepare('INSERT INTO views VALUES (?,?,?,?,?)');
	insert.run(cloud, '1', 'Target', crypto.randomUUID(), null);
	insert.run(cloud, '2', '', crypto.randomUUID(), '{"facets":["s:123"]}');
	// Exercise the real sealed format well beyond the old spread argument limit.
	views.exec('BEGIN');
	for (let i = 3; i <= 1600; i++) insert.run(cloud, String(i), 'Flag', crypto.randomUUID(), '{"mode":"board"}');
	views.exec('COMMIT');
	const now = Date.now(), old = now - 60 * day;
	const add = async (account, collected) => {
		const grant = { site: c.site, account, collected, session: crypto.randomUUID(), access: 'never-export' };
		const data = await seal(JSON.stringify(grant), c.key);
		grants.prepare('INSERT INTO grants VALUES (?,?,?)').run(crypto.randomUUID(), now + day, data);
	};
	for (const person of ['permanent', 'to-remove', 'to-correct']) await add(person, old);
	upgrade(dir, c.site, 'to-remove');
	let actions = {};
	t.mock.method(globalThis, 'fetch', async (_, init) => {
		const [{ accountId }] = JSON.parse(init.body).accounts;
		const status = actions[accountId];
		return status ? Response.json({ accounts: [{ accountId, status }] }) : new Response(null, { status: 204 });
	});
	const reportOnce = () => report(grants, c, async () => 'Bearer synthetic');
	await reportOnce();
	bindInventory(grants, c);
	views.prepare("UPDATE views SET defaults = ? WHERE id='2'").run('{"facets":["l:sensitive"]}');
	await assert.rejects(capture(dir, c));
	views.prepare("UPDATE views SET defaults = ? WHERE id='2'").run('{"facets":["s:123"]}');
	const initial = run(0, ['capture', base]);
	const snapshot = readFileSync(base, 'utf8');
	assert.equal(statSync(base).mode & 0o777, 0o600);
	assert.equal(initial.sha256, fingerprint(snapshot));
	assert.ok(snapshot.startsWith('v1.') && snapshot.length > 200000);
	assert.doesNotMatch(snapshot, /permanent|never-export|Target/);
	const key = createHmac('sha256', c.key).update(JSON.stringify(['privacy-recovery-v2', 'capture', c.id, c.site])).digest('hex');
	const payload = await unseal(snapshot, key);
	assert.doesNotMatch(payload, /never-export|session|access|grant|handle|refresh|token/i);
	run(1, ['capture', base]);
	assert.equal(readFileSync(base, 'utf8'), snapshot);
	const stale = await reconcile(dir, c, snapshot);
	grants.prepare('INSERT INTO privacy_unresolved (tag,data) VALUES (?,?)').run(tag(c, 'missing-age'), 'unresolved');
	await assert.rejects(reconcile(dir, c, snapshot));
	grants.exec('DELETE FROM privacy_unresolved');
	const noAge = await seal(JSON.stringify({ site: c.site, account: 'permanent' }), c.key);
	grants.prepare("INSERT INTO grants VALUES ('expired', ?, ?)").run(now - day, noAge);
	await assert.rejects(capture(dir, c));
	grants.exec("DELETE FROM grants WHERE handle='expired'");
	const pending = await seal(JSON.stringify({ grant: { site: c.site, account: 'permanent', collected: now } }), c.key);
	grants.prepare("INSERT INTO grants VALUES ('pending', ?, ?)").run(now + day, pending);
	await assert.rejects(capture(dir, c));
	grants.exec("DELETE FROM grants WHERE handle='pending'");
	// A later correction or erasure may retire a session, never its upgrade decision.
	actions = { 'to-remove': 'closed', 'to-correct': 'updated' };
	grants.exec('UPDATE privacy SET due = due - 604800000, lastSuccess = lastSuccess - 604800000');
	await add('new', now);
	await assert.rejects(reconcile(dir, c, snapshot)); // No inventory for the new person yet.
	await reportOnce();
	assert.ok(requiresOAuth(dir, c.site, 'to-remove'));
	// A later source missing an old marker must never overwrite that decision.
	db(dir, 'upgrades').exec('DELETE FROM upgrades');
	upgrade(dir, c.site, 'new');
	(await prepareSubject(grants, c, 'permanent', old - day))();
	// Simulate a later interval and a provider pause, including for erased accounts.
	grants.exec('UPDATE privacy SET due = due + 86400000');
	const retry = now + 240000;
	grants.prepare("INSERT INTO privacy (tag, due) VALUES ('retry', ?)").run(retry);
	views.exec("DELETE FROM views WHERE id='1'");
	views.prepare("UPDATE views SET defaults = ?, revision = ? WHERE id='2'").run('{"facets":["c:Done"]}', crypto.randomUUID());
	insert.run(cloud, '1800', 'Inbox', crypto.randomUUID(), null);
	grants.prepare('INSERT INTO privacy_attempts (tag, started) VALUES (?,?)').run(tag(c, 'new'), now);
	await assert.rejects(reconcile(dir, c, snapshot));
	grants.exec('DELETE FROM privacy_attempts');
	const { sha256 } = run(0, ['reconcile', base, delta]);
	const evidence = readFileSync(delta, 'utf8');
	assert.equal(sha256, fingerprint(evidence));
	assert.ok(evidence.length < snapshot.length / 5);
	assert.equal(statSync(delta).mode & 0o777, 0o600);
	run(1, ['stage', base, delta, target]);
	for (const other of [{ id: 'other' }, { site: 'https://other.atlassian.net' }, { key: '' }, { key: crypto.randomUUID() }])
		await assert.rejects(stage(target, { ...c, ...other }, snapshot, evidence, sha256));
	await assert.rejects(stage(target, c, snapshot, stale, sha256));
	await assert.rejects(stage(target, c, snapshot.slice(0, -8), evidence, sha256));
	await assert.rejects(stage(target, c, snapshot, evidence.slice(0, -8), fingerprint(evidence.slice(0, -8))));
	await assert.rejects(stage(target, c, await capture(dir, c), evidence, sha256));
	assert.equal(existsSync(target), false);
	mkdirSync(target);
	await assert.rejects(stage(target, c, snapshot, evidence, sha256));
	assert.deepEqual(readdirSync(target), []);
	rmSync(target, { recursive: true });
	// Restore independently of the original directory, using only the two artifacts and digest.
	assert.deepEqual(run(0, ['stage', base, delta, target], sha256), { views: 1600, upgrades: 2, subjects: 2, schedules: 5 });
	run(1, ['stage', base, delta, target], sha256);
	assert.deepEqual(readdirSync(target).sort(), ['grants.sqlite', 'upgrades.sqlite', 'views.sqlite']);
	assert.equal(statSync(target).mode & 0o777, 0o700);
	for (const file of readdirSync(target)) assert.equal(statSync(join(target, file)).mode & 0o777, 0o600);
	const staged = db(target, 'grants');
	const followup = settingsFollowup(grants);
	assert.ok(followup);
	assert.equal(settingsFollowup(staged), followup);
	assert.equal(staged.prepare("SELECT COUNT(*) n FROM sqlite_schema WHERE name='grants'").get().n, 0);
	const rows = staged.prepare('SELECT * FROM privacy_subjects').all();
	assert.equal(rows.length, 2);
	for (const row of rows) {
		const decoded = JSON.parse(await unseal(row.data, c.key));
		assert.deepEqual(Object.keys(decoded), ['account']);
		assert.ok(['permanent', 'new'].includes(decoded.account));
		assert.equal(row.tag, tag(c, decoded.account));
		assert.equal(row.oldest, decoded.account === 'new' ? now : old - day);
		assert.ok(row.inactive >= now);
	}
	const schedules = db => db.prepare('SELECT * FROM privacy ORDER BY tag').all();
	assert.deepEqual(schedules(staged), schedules(grants));
	const currentViews = db => db.prepare('SELECT * FROM views ORDER BY cloud, id').all();
	assert.deepEqual(currentViews(db(target, 'views')), currentViews(views));
	const restored = await import('../src/lib/server/upgrades.ts?restored');
	assert.equal(restored.requiresOAuth(target, c.site, 'new'), true);
	assert.equal(restored.requiresOAuth(target, c.site, 'to-remove'), true);
	assert.equal(restored.requiresOAuth(target, c.site, 'other'), false);
	grants.prepare("UPDATE privacy SET due = ? WHERE tag = ?").run(now + day, tag(c, 'permanent'));
	await assert.rejects(reconcile(dir, c, snapshot));
	grants.prepare('UPDATE privacy_subjects SET data = ?').run(grants.prepare('SELECT data FROM grants LIMIT 1').get().data);
	await assert.rejects(capture(dir, c));
});
