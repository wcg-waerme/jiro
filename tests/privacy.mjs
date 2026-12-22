// Node 24. In-memory SQLite, synthetic encrypted grants, no network or provider credentials.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { seal } from '../src/lib/server/seal.ts';
import { privacyGeneration, report } from '../src/lib/server/privacy.ts';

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
