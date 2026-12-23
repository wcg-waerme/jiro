// Node 24. In-memory SQLite, synthetic encrypted grants, no network or provider credentials.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { seal } from '../src/lib/server/seal.ts';
import { prepareSubject, privacyGeneration, report, tag } from '../src/lib/server/privacy.ts';
import { privacyMonitor } from '../src/lib/server/report-health.ts';

const site = 'https://demo.atlassian.net';
const c = { site, key: crypto.randomUUID(), id: 'synthetic' };
const day = 86_400_000;
const now = Date.now();

function fixture(t) {
	const db = new DatabaseSync(':memory:');
	db.exec('CREATE TABLE grants (handle TEXT PRIMARY KEY, expires INTEGER NOT NULL, data TEXT NOT NULL) STRICT');
	t.after(() => db.close());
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

test('oldest copy per account, no pending-only, expired, unknown or foreign reports, durable cycle', async t => {
	const { add, calls, run, handles, db } = fixture(t);
	await add('one');
	await add('one', { collected: now - day });
	await add('unknown');
	await add('other', { site: 'https://other.atlassian.net' });
	await add('pending', { pending: true });
	const expired = await add('expired', { expiry: now });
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
	const { add, run, handles } = fixture(t);
	const version = privacyGeneration();
	await add('one');
	await add('one', { pending: true });
	const other = await add('two');
	const foreign = await add('one', { site: 'https://other.atlassian.net' });
	fixture.response = () => Response.json({ accounts: [{ accountId: 'one', status }] });
	await assert.rejects(run(now, async handle => handle === other ? undefined : 'Bearer synthetic'), /incomplete/);
	assert.deepEqual(handles().sort(), [other, foreign].sort());
	assert.equal(privacyGeneration(), version + 1);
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
	const { add, run, calls, handles } = fixture(t);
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
	await add('one');
	await add('one', { pending: true });
	fixture.response = () => Response.json({ accounts: [{ accountId: 'one', status }] }, { headers: { 'Cycle-Period': 'bad' } });
	await assert.rejects(run(), { reason: 'invalid' });
	assert.deepEqual(handles(), []);
	assert.equal(db.prepare('SELECT COUNT(*) AS n FROM privacy_subjects').get().n, 0);
});

test('ambiguous responses do not erase any grant, including on an invalid cycle', async t => {
	const { add, run, handles } = fixture(t);
	const handle = await add('one');
	const closed = { accountId: 'one', status: 'closed' };
	for (const accounts of [null, [], [closed, closed], [{ ...closed, accountId: 'two' }], [{ ...closed, status: 'other' }]]) {
		fixture.response = () => Response.json({ accounts }, { headers: { 'Cycle-Period': 'bad' } });
		await assert.rejects(run(), { reason: 'invalid' });
		assert.deepEqual(handles(), [handle]);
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

test('operational events contain only bounded states, remind hourly and recover once', () => {
	const events = [];
	let time = now;
	const health = privacyMonitor(event => events.push(event), () => time);
	health('ok');
	health('no-session');
	health('no-session');
	time += 3_600_000;
	health('no-session');
	health('ok');
	health('ok');
	const down = { source: 'jiro.privacy', state: 'unavailable', reason: 'no-session' };
	assert.deepEqual(events, [down, down, { source: 'jiro.privacy', state: 'recovered', reason: 'ok' }]);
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
