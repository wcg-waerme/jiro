// Node 24. In-memory SQLite, synthetic encrypted grants, no network or provider credentials.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { jiraCache } from '../src/lib/server/jira-cache.ts';
import { seal } from '../src/lib/server/seal.ts';
import { personalPreference } from '../src/lib/server/personal-preferences.ts';
import {
	expireUntracked, inventory, prepareRemoval, prepareSubject, privacyGeneration, reconcileAge, reconcileAttempt, report, ReportingError, tag
} from '../src/lib/server/privacy.ts';
import { privacyMonitor } from '../src/lib/server/report-health.ts';
import { createWorker } from '../src/lib/server/privacy-worker.ts';
import { acknowledgeFollowup, settingsDue, settingsFollowup, touchSettings } from '../src/lib/server/preference-review.ts';
import './privacy-alerts.mjs';

const site = 'https://demo.atlassian.net';
const c = { site, key: crypto.randomUUID(), id: 'synthetic' };
const day = 86_400_000;
const now = Date.now();

function fixture(t, file = ':memory:') {
	const db = new DatabaseSync(file);
	db.exec('CREATE TABLE grants (handle TEXT PRIMARY KEY, expires INTEGER NOT NULL, data TEXT NOT NULL) STRICT');
	t.after(() => { if (db.isOpen) db.close(); });
	const add = async (account, options = {}) => {
		const handle = crypto.randomUUID();
		const grant = { site, account, session: crypto.randomUUID(), collected: now, ...options };
		const data = await seal(JSON.stringify(options.pending ? { grant } : grant), c.key);
		db.prepare('INSERT INTO grants VALUES (?, ?, ?)').run(handle, options.expiry ?? now + 30 * day, data);
		return handle;
	};
	const calls = [];
	t.mock.method(globalThis, 'fetch', async (url, init) => {
		calls.push({ url, ...init });
		return fixture.response();
	});
	fixture.response = () => new Response(null, { status: 204 });
	const run = (at = now, auth = async () => 'Bearer synthetic') => report(db, c, auth, at);
	const handles = () => db.prepare('SELECT handle FROM grants').all().map(row => row.handle);
	return { add, calls, run, handles, db };
}

for (const status of ['updated', 'closed']) test(status + ' cannot resolve an outstanding settings review', async t => {
	const dir = mkdtempSync(join(tmpdir(), 'jiro-privacy-review-'));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const file = join(dir, 'fixture.sqlite');
	const { db, calls, add, handles } = fixture(t, file);
	await add('one');
	const events = [];
	const check = async (store, at) => {
		const worker = createWorker(event => events.push(event), () => at);
		await worker.check(onReview => report(store, { ...c, onReview }, async () => 'Bearer synthetic', at), () => store);
		assert.ok(worker.healthy());
	};
	await check(db, now); // Unknown activity, unchanged at the provider.
	assert.deepEqual(events.map(e => [e.source, e.state]), [['jiro.privacy.settings', 'unavailable']]);
	fixture.response = () => Response.json({ accounts: [{ accountId: 'one', status }] });
	const at = now + 8 * day;
	await check(db, at);
	assert.deepEqual(handles(), []);
	assert.equal(db.prepare('SELECT 1 FROM privacy_subjects').get(), undefined);
	assert.equal(db.prepare('SELECT 1 FROM privacy_settings').get(), undefined);
	assert.equal(events.some(e => e.state === 'recovered'), false);
	assert.ok(settingsDue(db, at));
	const revision = settingsFollowup(db);
	assert.ok(revision);
	assert.deepEqual({ ...db.prepare('SELECT * FROM privacy_settings_followup').get() }, { slot: 1, revision });
	db.close();
	const restarted = new DatabaseSync(file);
	t.after(() => restarted.close());
	await check(restarted, at);
	(await prepareSubject(restarted, c, 'one', now))();
	touchSettings(restarted, tag(c, 'one'), at); // A returning device cannot acknowledge a review.
	await check(restarted, at);
	assert.equal(calls.length, 2);
	assert.equal(events.some(e => e.state === 'recovered'), false);
	assert.ok(settingsDue(restarted, at));
	acknowledgeFollowup(restarted, revision);
	await check(restarted, at);
	assert.equal(settingsDue(restarted, at), false);
	assert.deepEqual(events.filter(e => e.state === 'recovered'), [
		{ source: 'jiro.privacy.settings', state: 'recovered', reason: 'ok' }
	]);
});

test('a process restart after lost delivery must not repeat a possibly accepted report', async t => {
	const dir = mkdtempSync(join(tmpdir(), 'jiro-privacy-interrupt-'));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const file = join(dir, 'fixture.sqlite');
	const { db, calls, add, run } = fixture(t, file);
	await add('synthetic');
	fixture.response = () => { throw new Error('dropped after dispatch'); };
	await assert.rejects(run(), /incomplete/);
	db.close();
	const restarted = new DatabaseSync(file);
	t.after(() => restarted.close());
	fixture.response = () => new Response(null, { status: 204 });
	await assert.rejects(report(restarted, c, async () => 'Bearer synthetic', now + day), { reason: 'uncertain' });
	assert.equal(calls.length, 1);
	const attempt = restarted.prepare('SELECT * FROM privacy_attempts').get();
	assert.equal(attempt.tag, tag(c, 'synthetic'));
	assert.equal(restarted.prepare('SELECT COUNT(*) AS n FROM privacy').get().n, 0);
	const rejected = { result: 'rejected', retryUntil: now + 2 * day };
	await assert.rejects(reconcileAttempt(restarted, c, { ...attempt, started: attempt.started - 1 }, rejected), { reason: 'uncertain' });
	await assert.rejects(reconcileAttempt(restarted, { ...c, id: 'foreign' }, attempt, rejected), { reason: 'invalid' });
	await reconcileAttempt(restarted, c, attempt, rejected);
	assert.equal(await report(restarted, c, async () => 'Bearer synthetic', now + day), 'throttled');
	assert.equal(calls.length, 1);
	await report(restarted, c, async () => 'Bearer synthetic', now + 2 * day);
	assert.equal(calls.length, 2);
	await assert.rejects(reconcileAttempt(restarted, c, attempt, rejected), { reason: 'uncertain' });
});

for (const result of ['unchanged', 'updated', 'closed']) test('offline reconciliation of verified ' + result + ' after interruption', async t => {
	const { db, calls, add, run, handles } = fixture(t);
	const original = await add('one');
	const unrelated = await add('two');
	fixture.response = () => calls.length === 1 ? new Response('{') : new Response(null, { status: 204 });
	await assert.rejects(run(), { reason: 'invalid' });
	assert.equal(calls.length, 2);
	await assert.rejects(run(), { reason: 'uncertain' });
	assert.equal(calls.length, 2);
	const attempt = db.prepare('SELECT * FROM privacy_attempts').get();
	const accepted = { result, acceptedAt: attempt.started, cycleDays: 4 };
	for (const bad of [{ result: 'other' }, { acceptedAt: now - 1 }, { cycleDays: 0 }, { cycleDays: null }])
		await assert.rejects(reconcileAttempt(db, c, attempt, { ...accepted, ...bad }), { reason: 'invalid' });
	assert.deepEqual(handles().sort(), [original, unrelated].sort());
	await reconcileAttempt(db, c, attempt, accepted);
	assert.deepEqual(handles().sort(), result === 'unchanged' ? [original, unrelated].sort() : [unrelated]);
	const schedule = db.prepare('SELECT * FROM privacy WHERE tag = ?').get(attempt.tag);
	assert.equal(schedule.due, attempt.started + 4 * day);
	assert.equal(schedule.lastSuccess, attempt.started);
	await run(now + day);
	assert.equal(calls.length, 2);
});

test('a settings review that became due while delivery was uncertain survives reconciliation', async t => {
	const { db, add, run } = fixture(t);
	await add('one');
	touchSettings(db, tag(c, 'one'), now - 88 * day);
	fixture.response = () => new Response('{');
	await assert.rejects(run(), { reason: 'invalid' });
	assert.equal(settingsDue(db, now), false);
	const attempt = db.prepare('SELECT * FROM privacy_attempts').get();
	await reconcileAttempt(db, c, attempt, {
		result: 'closed', acceptedAt: attempt.started, cycleDays: 7
	}, now + 3 * day);
	assert.ok(settingsFollowup(db));
});

test('a failed schedule write cannot partially erase a grant or release a pending attempt', async t => {
	const { db, calls, add, run, handles } = fixture(t);
	const original = await add('one');
	fixture.response = () => {
		db.exec("CREATE TRIGGER broken BEFORE INSERT ON privacy BEGIN SELECT RAISE(FAIL, 'test'); END");
		return Response.json({ accounts: [{ accountId: 'one', status: 'closed' }] });
	};
	await assert.rejects(run(), { reason: 'temporary' });
	await assert.rejects(run(), { reason: 'uncertain' });
	assert.equal(calls.length, 1);
	assert.deepEqual(handles(), [original]);
	assert.equal(db.prepare('SELECT COUNT(*) AS n FROM privacy_subjects').get().n, 1);
	assert.equal(settingsFollowup(db), null);
	assert.equal(db.prepare('SELECT pending FROM privacy_settings').get().pending, 1);
});

for (const status of [204, 429, 503]) test('restart respects persisted ' + status + ' timing across a new authorization', async t => {
	const dir = mkdtempSync(join(tmpdir(), 'jiro-privacy-cycle-'));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const file = join(dir, 'fixture.sqlite');
	const { db, calls, add, run } = fixture(t, file);
	await add('synthetic', { expiry: now + 60_000 });
	fixture.response = () => new Response(null, { status, headers: { 'Cycle-Period': '2', 'Retry-After': '90000' } });
	if (status === 204) await run();
	else await assert.rejects(run(), { reason: 'throttled' });
	const due = db.prepare('SELECT due FROM privacy').get().due;
	assert.ok(due >= now + (status === 204 ? 2 * day : 90_000_000));
	db.close();
	const restarted = new DatabaseSync(file);
	t.after(() => restarted.close());
	const check = time => report(restarted, c, async () => 'Bearer synthetic', time);
	assert.equal(await check(due - 1), status === 204 ? undefined : 'throttled');
	assert.equal(restarted.prepare('SELECT COUNT(*) AS n FROM grants').get().n, 0);
	await assert.rejects(check(due), { reason: 'no-session' });
	assert.equal(calls.length, 1);
	const renewed = { site, account: 'synthetic', session: crypto.randomUUID(), collected: due };
	restarted.prepare('INSERT INTO grants VALUES (?, ?, ?)').run(crypto.randomUUID(), due + day, await seal(JSON.stringify(renewed), c.key));
	fixture.response = () => new Response(null, { status: 204 });
	await check(due);
	assert.equal(calls.length, 2);
	assert.equal(JSON.parse(calls[1].body).accounts[0].updatedAt, new Date(now).toISOString());
});

test('expiry before the first pass retains the earliest known age for the next authorization', async t => {
	const { db, calls, add, run, handles } = fixture(t);
	const oldest = now - 40 * day;
	const expired = await add('expired', { expiry: now, collected: oldest });
	await assert.rejects(run(), { reason: 'no-session' });
	assert.equal(calls.length, 0);
	assert.equal(handles().includes(expired), false);
	assert.equal(db.prepare('SELECT oldest FROM privacy_subjects').get().oldest, oldest);
	await add('expired');
	await run();
	assert.equal(JSON.parse(calls[0].body).accounts[0].updatedAt, new Date(oldest).toISOString());
});

test('legacy grants cannot substitute login or expiry time for the oldest retrieval', async t => {
	const { db, calls, add, run, handles } = fixture(t);
	const old = await add('legacy', { expiry: now, collected: undefined });
	await add('legacy');
	await assert.rejects(run(), { reason: 'unknown-age' });
	assert.equal(handles().includes(old), false);
	assert.equal(calls.length, 0);
	assert.equal(db.prepare('SELECT count(*) AS n FROM privacy_unresolved').get().n, 1);
	const id = tag(c, 'legacy');
	const verified = now - 60 * day;
	await assert.rejects(reconcileAge(db, c, id, now + day), { reason: 'invalid' });
	await assert.rejects(reconcileAge(db, { ...c, id: 'foreign' }, id, verified), { reason: 'invalid' });
	await reconcileAge(db, c, id, verified);
	assert.equal(db.prepare('SELECT count(*) AS n FROM privacy_unresolved').get().n, 0);
	await run();
	assert.equal(JSON.parse(calls[0].body).accounts[0].updatedAt, new Date(verified).toISOString());
});

test('local inventory never calls the provider and blocks reconciliation while a legacy grant survives', async t => {
	const { db, calls, add, run } = fixture(t);
	const handle = await add('legacy', { collected: undefined, session: 'old' });
	const id = tag(c, 'legacy');
	const { unknownAge } = await inventory(db, c, now);
	assert.equal(unknownAge, true);
	assert.equal(calls.length, 0);
	assert.equal(JSON.stringify(db.prepare('SELECT * FROM privacy_unresolved').get()).includes('legacy'), false);
	await assert.rejects(reconcileAge(db, c, id, now), { reason: 'unknown-age' });
	(await prepareRemoval(db, c, handle, 'old'))();
	await add('legacy', { collected: now - day });
	await add('unrelated');
	await assert.rejects(run(), { reason: 'unknown-age' });
	assert.equal(calls.length, 1);
	assert.equal(JSON.parse(calls[0].body).accounts[0].accountId, 'unrelated');
	await reconcileAge(db, c, id, now);
	await run();
	assert.equal(JSON.parse(calls[1].body).accounts[0].updatedAt, new Date(now - day).toISOString());
});

test('logout before the first pass retains the acquisition and a staged logout cannot resurrect an erasure', async t => {
	const { db, calls, handles, add, run } = fixture(t);
	const handle = await add('one', { collected: now - day, session: 'first' });
	await assert.rejects(prepareRemoval(db, c, handle, 'wrong'), { reason: 'invalid' });
	const remove = await prepareRemoval(db, c, handle, 'first');
	assert.deepEqual(handles(), [handle]);
	remove();
	assert.deepEqual(handles(), []);
	assert.equal(db.prepare('SELECT oldest FROM privacy_subjects').get().oldest, now - day);
	assert.equal(calls.length, 0);
	const fresh = await add('one', { session: 'second' });
	const late = await prepareRemoval(db, c, fresh, 'second');
	fixture.response = () => Response.json({ accounts: [{ accountId: 'one', status: 'updated' }] });
	await run();
	late();
	assert.equal(JSON.parse(calls[0].body).accounts[0].updatedAt, new Date(now - day).toISOString());
	assert.equal(db.prepare('SELECT count(*) AS n FROM privacy_subjects').get().n, 0);
});

test('oldest copy per account, no pending-only, unknown or foreign reports, durable cycle', async t => {
	const { add, calls, run, handles, db } = fixture(t);
	await add('one');
	await add('one', { collected: now - day });
	await add('unknown');
	await add('other', { site: 'https://other.atlassian.net' });
	await add('pending', { pending: true });
	const expired = await add('expired-pending', { expiry: now, pending: true });
	fixture.response = () => new Response(null, { status: 204, headers: { 'Cycle-Period': '3' } });
	await run();
	assert.equal(handles().includes(expired), false);
	assert.equal(calls.length, 1);
	const [call] = calls;
	assert.equal(call.url, 'https://api.atlassian.com/app/report-accounts/');
	assert.equal(call.method, 'POST');
	assert.equal(call.redirect, 'error');
	assert.equal(call.headers.Authorization, 'Bearer synthetic');
	assert.deepEqual(JSON.parse(call.body), { accounts: [{ accountId: 'one', updatedAt: new Date(now - day).toISOString() }] });
	assert.notEqual(db.prepare('SELECT tag FROM privacy').get().tag, 'one');
	await run(now + 2 * day);
	assert.equal(calls.length, 1);
	await run(now + 4 * day);
	assert.equal(calls.length, 2);
});

for (const status of ['closed', 'updated']) test(status + ' erases matching live and pending grants only', async t => {
	const { add, run, handles, db } = fixture(t);
	const version = privacyGeneration();
	await add('one');
	await add('one', { pending: true });
	const other = await add('two');
	const foreign = await add('one', { site: 'https://other.atlassian.net' });
	const prefs = (account, update) => personalPreference(db,
		{ key: c.key, cloud: 'tenant', tag: tag(c, account), active: () => true }, 'sidebar', update);
	const edit = { revision: null, value: '{"Views":"used"}' };
	for (const account of ['one', 'two']) assert.equal((await prefs(account, edit)).status, 200);
	fixture.response = () => Response.json({ accounts: [{ accountId: 'one', status }] });
	await assert.rejects(run(now, async handle => handle === other ? undefined : 'Bearer synthetic'), /incomplete/);
	assert.deepEqual(handles().sort(), [other, foreign].sort());
	assert.equal(privacyGeneration(), version + 1);
	assert.equal((await prefs('one')).value, null);
	assert.equal((await prefs('two')).value, edit.value);
});

test('private settings reject stale revisions, row swaps, and updates crossing logout', async t => {
	const { db } = fixture(t);
	let active = true;
	const owner = { key: c.key, tag: tag(c, 'owner'), cloud: 'first', active: () => active };
	const edit = { revision: null, value: '{"Views":"changed"}' };
	const write = update => personalPreference(db, owner, 'sidebar', update);
	const attempts = await Promise.all([write(edit), write(edit)]);
	assert.deepEqual(attempts.map(r => r.status).sort(), [200, 409]);
	const { revision } = await write();
	assert.equal((await personalPreference(db, { ...owner, cloud: 'second' }, 'sidebar')).value, null);
	assert.equal((await personalPreference(db, { ...owner, tag: tag({ ...c, id: 'foreign' }, 'owner') }, 'sidebar')).value, null);
	const next = { revision, value: '{"Spaces":"personal"}' };
	const saving = write(next);
	active = false;
	assert.equal((await saving).status, 401);
	active = true;
	assert.equal((await write()).value, edit.value);
	assert.equal((await write(next)).status, 200);
	assert.equal((await write(next)).status, 409);
	const row = db.prepare('SELECT data FROM personal_preferences').get();
	assert.ok(row.data.startsWith('v1.') && !row.data.includes('Spaces'));
	db.exec("UPDATE personal_preferences SET cloud = 'other'");
	assert.equal((await personalPreference(db, { ...owner, cloud: 'other' }, 'sidebar')).status, 503);
});

test('rate limit survives another pass and blocks subsequent accounts', async t => {
	const { add, run, calls } = fixture(t);
	await add('one');
	await add('two');
	fixture.response = () => new Response(null, { status: 429, headers: { 'Retry-After': '600' } });
	await assert.rejects(run(), /incomplete/);
	await run(now + 1000);
	assert.equal(calls.length, 1);
	fixture.response = () => new Response(null, { status: 204 });
	await run(now + day);
	assert.equal(calls.length, 3);
});

test('permission failures, redirects, network errors and unrelated actions do not erase or mark success', async t => {
	const { add, run, calls, handles, db } = fixture(t);
	const handle = await add('one');
	for (const response of [
		() => new Response(null, { status: 403 }),
		() => Response.redirect('https://example.invalid/'),
		() => { throw new Error('synthetic'); },
		() => Response.json({ accounts: [{ accountId: 'someone-else', status: 'closed' }] })
	]) {
		fixture.response = response;
		await assert.rejects(run(), /incomplete/);
		assert.deepEqual(handles(), [handle]);
		assert.equal(db.prepare('SELECT count(*) AS n FROM privacy').get().n, 0);
		const attempt = db.prepare('SELECT * FROM privacy_attempts').get();
		if (attempt) await reconcileAttempt(db, c, attempt, { result: 'rejected', retryUntil: null });
	}
	assert.equal(calls.length, 4);
});

test('a retained grant without authorization is retried and never marked reported', async t => {
	const { add, calls, run, db } = fixture(t);
	await add('one');
	await assert.rejects(run(now, async () => undefined), /incomplete/);
	assert.equal(db.prepare('SELECT COUNT(*) AS n FROM privacy').get().n, 0);
	await run(now + 1000);
	assert.equal(calls.length, 1);
});

for (const status of [401, 403]) test(status + ' tries the next session of the same account, then respects the reporting cycle', async t => {
	const { add, calls, run, db } = fixture(t);
	const preferred = await add('one');
	await add('one', { expiry: now + 2 * day });
	const auth = async handle => handle === preferred ? 'Bearer first' : 'Bearer second';
	fixture.response = () => new Response(null, { status: calls.length === 1 ? status : 204 });
	await run(now, auth);
	assert.deepEqual(calls.map(c => c.headers.Authorization), ['Bearer first', 'Bearer second']);
	const row = db.prepare('SELECT lastSuccess, due FROM privacy').get();
	assert.ok(row.lastSuccess >= now);
	assert.equal(row.due, row.lastSuccess + 7 * day);
	await run(now + day, auth);
	assert.equal(calls.length, 2);
	fixture.response = () => new Response(null, { status });
	await assert.rejects(run(now + 8 * day, auth), { reason: status === 401 ? 'unauthorized' : 'forbidden' });
	assert.deepEqual(db.prepare('SELECT lastSuccess, due FROM privacy').get(), row);
});

test('refresh can revoke the last grant without dropping an overdue report or borrowing an unrelated session', async t => {
	const { add, calls, db, run } = fixture(t);
	const revoked = await add('synthetic-subject');
	const owner = await add('owner');
	const auth = async handle => {
		if (handle === owner) return 'Bearer designated';
		assert.equal(handle, revoked);
		db.prepare('DELETE FROM grants WHERE handle = ?').run(handle);
	};
	await assert.rejects(run(now, auth), { reason: 'no-session' });
	assert.deepEqual(calls.map(r => JSON.parse(r.body).accounts[0].accountId), ['owner']);
	const stored = db.prepare('SELECT * FROM privacy_subjects').all();
	assert.equal(stored.length, 2);
	assert.equal(JSON.stringify(stored).includes('synthetic-subject'), false);
	await assert.rejects(run(now + 1, auth), { reason: 'no-session' });
	assert.equal(calls.length, 1);
	await report(db, { ...c, reporter: 'owner' }, auth, now + 2);
	assert.equal(calls.length, 2);
	assert.equal(calls[1].url, 'https://api.atlassian.com/app/report-accounts/');
	assert.equal(calls[1].headers.Authorization, 'Bearer designated');
	assert.deepEqual(JSON.parse(calls[1].body).accounts, [{ accountId: 'synthetic-subject', updatedAt: new Date(now).toISOString() }]);
});

test('immediate logout, repeated login and a later inactive-device review preserve oldest collection time', async t => {
	const { db, calls, add } = fixture(t);
	const original = now - 20 * day;
	(await prepareSubject(db, c, 'inactive', original))();
	(await prepareSubject(db, c, 'inactive', now))();
	await add('owner', { expiry: now + 45 * day });
	const run = at => report(db, { ...c, reporter: 'owner' }, async () => 'Bearer designated', at);
	await run(now);
	assert.equal(await run(now + 31 * day), 'review');
	assert.deepEqual(calls.flatMap(r => JSON.parse(r.body).accounts).filter(a => a.accountId === 'inactive').map(a => a.updatedAt),
		[new Date(original).toISOString(), new Date(original).toISOString()]);
});

for (const status of ['closed', 'updated']) test('valid ' + status + ' erases before rejecting an invalid Cycle-Period', async t => {
	const { add, run, db, handles } = fixture(t);
	const flush = t.mock.method(jiraCache, 'clear');
	await add('one');
	await add('one', { pending: true });
	fixture.response = () => Response.json({ accounts: [{ accountId: 'one', status }] }, { headers: { 'Cycle-Period': 'bad' } });
	await assert.rejects(run(), { reason: 'invalid' });
	assert.deepEqual(flush.mock.calls.map(call => call.arguments), [[]]);
	assert.deepEqual(handles(), []);
	assert.equal(db.prepare('SELECT COUNT(*) AS n FROM privacy_subjects').get().n, 0);
});

test('ambiguous responses do not erase any grant, including on an invalid cycle', async t => {
	const { add, run, handles, db } = fixture(t);
	const handle = await add('one');
	const closed = { accountId: 'one', status: 'closed' };
	for (const accounts of [null, [], [closed, closed], [{ ...closed, accountId: 'two' }], [{ ...closed, status: 'other' }]]) {
		fixture.response = () => Response.json({ accounts }, { headers: { 'Cycle-Period': 'bad' } });
		await assert.rejects(run(), { reason: 'invalid' });
		assert.deepEqual(handles(), [handle]);
		await assert.rejects(run(), { reason: 'uncertain' });
		await reconcileAttempt(db, c, db.prepare('SELECT * FROM privacy_attempts').get(), { result: 'rejected', retryUntil: null });
	}
});

test('service outage pauses the entire worker and retains overdue state during backoff', async t => {
	const { add, run, calls } = fixture(t);
	await add('one');
	await add('one');
	await add('two');
	fixture.response = () => new Response(null, { status: 503, headers: { 'Retry-After': new Date(now + day).toUTCString() } });
	await assert.rejects(run(), { reason: 'throttled' });
	assert.equal(await run(now + 1000), 'throttled');
	assert.equal(calls.length, 1);
	fixture.response = () => new Response(null, { status: 204 });
	await run(now + day);
	assert.equal(calls.length, 3);
});

test('legacy schedule migrates without resetting a future cycle', async t => {
	const { db, add, run, calls } = fixture(t);
	await add('one');
	await run();
	db.exec('ALTER TABLE privacy DROP COLUMN lastSuccess');
	await run(now + 1000);
	assert.equal(calls.length, 1);
	await run(now + 8 * day);
	assert.equal(calls.length, 2);
	assert.ok(db.prepare('SELECT lastSuccess FROM privacy').get().lastSuccess > now);
});

test('missing authorization and provider backoff cannot hide an overdue review', async t => {
	const { db, add } = fixture(t);
	const events = [];
	const monitor = privacyMonitor(event => events.push(event), () => now, 'jiro.privacy.review');
	const check = at => report(db, { ...c, onReview: due => monitor(due ? 'review' : 'ok') }, async () => 'Bearer synthetic', at);
	(await prepareSubject(db, c, 'inactive', now))();
	await assert.rejects(check(now), { reason: 'no-session' });
	await assert.rejects(check(now + 30 * day - 1), { reason: 'no-session' });
	assert.equal(events.length, 0);
	await assert.rejects(check(now + 30 * day), { reason: 'no-session' });
	db.prepare("INSERT INTO privacy (tag, due) VALUES ('retry', ?)").run(now + 32 * day);
	assert.equal(await check(now + 31 * day), 'throttled');
	assert.equal(db.prepare('SELECT oldest FROM privacy_subjects').get().oldest, now);
	await add('inactive', { expiry: now + 60 * day });
	assert.equal(await check(now + 31 * day), 'throttled');
	assert.deepEqual(events, [
		{ source: 'jiro.privacy.review', state: 'unavailable', reason: 'review' },
		{ source: 'jiro.privacy.review', state: 'recovered', reason: 'ok' }
	]);
});

test('reject placeholder subjects and invalid ages before persistence or reporting', async t => {
	const { db, add, calls, run } = fixture(t);
	for (const id of ['unknown', '', ' ', 1])
		await assert.rejects(prepareSubject(db, c, id, now), { reason: 'invalid' });
	for (const date of [0, -1, now + day, 1.5])
		await assert.rejects(prepareSubject(db, c, 'one', date), { reason: 'invalid' });
	await add('one', { collected: now + day });
	await assert.rejects(run(), { reason: 'invalid' });
	assert.equal(db.prepare('SELECT count(*) AS n FROM privacy_subjects').get().n, 0);
	assert.equal(calls.length, 0);
});

test('an old placeholder in the register never reaches a designated reporter', async t => {
	const { db, add, calls } = fixture(t);
	(await prepareSubject(db, c, 'one', now))();
	await add('owner');
	db.prepare('UPDATE privacy_subjects SET tag = ?, data = ?').run(tag(c, 'unknown'),
		await seal(JSON.stringify({ account: 'unknown' }), c.key));
	await assert.rejects(report(db, { ...c, reporter: 'owner' }, async () => 'Bearer synthetic'), { reason: 'invalid' });
	assert.equal(calls.length, 0);
});

test('ambiguous gateway and timeout replies hold the exact attempt even after a later pass', async t => {
	const { db, calls, add, run, handles } = fixture(t);
	const original = await add('fixture');
	for (const status of [202, 408, 500, 502, 504]) {
		const count = calls.length;
		fixture.response = () => new Response(null, { status });
		await assert.rejects(run(), { reason: 'uncertain' });
		await assert.rejects(run(now + day), { reason: 'uncertain' });
		assert.equal(calls.length, count + 1);
		assert.deepEqual(handles(), [original]);
		assert.equal(db.prepare('SELECT count(*) AS n FROM privacy').get().n, 0);
		await reconcileAttempt(db, c, db.prepare('SELECT * FROM privacy_attempts').get(), { result: 'rejected', retryUntil: null });
	}
});

test('ordinary OAuth expiry removes stale grants and pending flows without any inventory', async t => {
	const { db, add, handles, calls } = fixture(t);
	await add('expired', { expiry: now });
	await add('abandoned', { pending: true, expiry: now - 1 });
	const valid = await add('active', { expiry: now + 1 });
	expireUntracked(db, now);
	assert.deepEqual(handles(), [valid]);
	expireUntracked(db, now + 1);
	assert.deepEqual(handles(), []);
	assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name LIKE 'privacy%'").get().n, 0);
	assert.equal(calls.length, 0);
});

test('live cache subjects join the right register once with the oldest copy and no durable profile', async t => {
	const { db, calls, add } = fixture(t);
	const reporter = await add('owner');
	const ages = new Map([['owner', now - 2], ['author', now - 1], ['unknown', now]]);
	t.mock.method(jiraCache, 'people', () => ages);
	t.mock.method(jiraCache, 'oldest', (_, account) => ages.get(account));
	const send = () => report(db, { ...c, reporter: 'owner' }, async handle => {
		assert.equal(handle, reporter);
		return 'Bearer synthetic';
	}, now);
	await send();
	await send();
	assert.deepEqual(calls.map(call => JSON.parse(call.body).accounts[0]), [
		{ accountId: 'owner', updatedAt: new Date(now - 2).toISOString() },
		{ accountId: 'author', updatedAt: new Date(now - 1).toISOString() }
	]);
	assert.equal(db.prepare('SELECT count(*) n FROM privacy_subjects').get().n, 1);
	assert.equal(db.prepare('SELECT count(*) n FROM privacy_attempts').get().n, 0);
	ages.set('replacement', now - 2);
	await report(db, { ...c, reporter: 'owner' }, async () => { ages.set('replacement', now - 1); return 'Bearer synthetic'; }, now);
	assert.deepEqual(JSON.parse(calls.at(-1).body).accounts, [{ accountId: 'replacement', updatedAt: new Date(now - 1).toISOString() }]);
	ages.set('disappears', now);
	await report(db, { ...c, reporter: 'owner' }, async () => { ages.clear(); return 'Bearer synthetic'; }, now);
	assert.equal(calls.length, 3);
});

test('an uncertain transient report stays recoverable after eviction without persisting an ID', async t => {
	const { db, add, calls } = fixture(t);
	await add('owner');
	const reporter = { ...c, reporter: 'owner' };
	const ages = new Map([['visitor', now]]);
	t.mock.method(jiraCache, 'people', () => ages);
	t.mock.method(jiraCache, 'oldest', (_, account) => ages.get(account));
	const send = () => report(db, reporter, async () => 'Bearer synthetic', now);
	fixture.response = () => {
		if (calls.length === 2) throw new Error('dropped');
		return new Response(null, { status: 204 });
	};
	await assert.rejects(send(), { reason: 'uncertain' });
	const attempt = db.prepare('SELECT * FROM privacy_attempts').get();
	assert.equal(attempt.tag, tag(c, 'visitor'));
	assert.doesNotMatch(JSON.stringify(attempt), /visitor/);
	ages.clear();
	await assert.rejects(send(), { reason: 'uncertain' });
	assert.equal(calls.length, 2);
	const evidence = { result: 'closed', acceptedAt: Date.now(), cycleDays: 8 };
	await assert.rejects(reconcileAttempt(db, { ...c, id: 'foreign' }, attempt, evidence), { reason: 'invalid' });
	const flush = t.mock.method(jiraCache, 'clear');
	await reconcileAttempt(db, c, attempt, evidence);
	assert.equal(flush.mock.callCount(), 1);
	assert.equal(db.prepare('SELECT due FROM privacy WHERE tag=?').get(attempt.tag).due, evidence.acceptedAt + 8 * day);
	assert.equal(db.prepare('SELECT count(*) n FROM privacy_attempts').get().n, 0);
});

test('a lapsed designated session alarms once and a new session resumes only due reports', async t => {
	const { add, calls, db, handles } = fixture(t);
	(await prepareSubject(db, c, 'waiting', now))();
	let at = now;
	let expected = await add('owner');
	const events = [];
	const worker = createWorker(event => {
		if (event.source === 'jiro.privacy') events.push(event);
		return true;
	}, () => at);
	const pass = () => worker.check(onReview => report(db, { ...c, reporter: 'owner', onReview }, async handle => {
		assert.equal(handle, expected);
		return 'Bearer synthetic';
	}, at), () => db);
	fixture.response = () => new Response(null, { status: 204, headers: { 'Cycle-Period': '9' } });
	await pass();
	assert.equal(calls.length, 2);
	at += 8 * day;
	await pass();
	assert.equal(calls.length, 2);
	at = now + 31 * day;
	await pass();
	await pass();
	assert.equal(worker.healthy(), false);
	assert.deepEqual(handles(), []);
	assert.equal(calls.length, 2);
	assert.deepEqual(events, [{ source: 'jiro.privacy', state: 'unavailable', reason: 'no-session' }]);
	expected = await add('owner', { collected: at, expiry: at + 30 * day });
	at++;
	await pass();
	assert.equal(worker.healthy(), true);
	await pass();
	assert.equal(calls.length, 4);
	assert.equal(events.length, 2);
	assert.deepEqual(events[1], { source: 'jiro.privacy', state: 'recovered', reason: 'ok' });
});
