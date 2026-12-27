// Node 24, no provider connection. Deferred responses make races deterministic.
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { test } from 'node:test';
import { call, create } from './jira-cache-fixture.mjs';
import './jira-content.mjs';
import { maxBody, readKey } from '../src/lib/server/jira-read.ts';
import { projectCatalog } from '../src/lib/server/jira-catalog.ts';
import { fieldHints } from '../src/lib/shared/jira/field-roles.ts';

const fields = [
	{ id: 'customfield_1', name: 'Team', schema: { type: 'team' }, accountId: 'unneeded', description: 'do not retain' },
	{ id: 'customfield_2', name: 'Start', schema: { type: 'date', custom: 'jira:jpo-custom-field-baseline-start' } },
	{ id: 'customfield_3', name: 'Reviewers', schema: { items: 'user' } },
	{ id: 'customfield_4', name: 'Sprint', schema: { custom: 'com.pyxis.greenhopper.jira:gh-sprint' } }
];
const hints = { fieldHints: { team: 'customfield_1', start: 'customfield_2', reviewer: 'customfield_3', sprint: 'customfield_4' } };
const catalog = (headers = {}) => Response.json(fields, { headers });
const json = async promise => (await promise).json();

test('disabled by default, invalid configuration fails closed, no data left across restarts', async () => {
	for (const value of [undefined, '0', '-1', '2MiB', '129']) {
		const cache = create({ JIRO_JIRA_CACHE_MIB: value });
		let calls = 0;
		const read = () => json(cache.run(call(), () => { calls++; return catalog(); }));
		assert.deepEqual(await Promise.all([read(), read()]), [fields, fields]);
		assert.equal(calls, 2);
		assert.equal(cache.stats().entries, 0);
	}
	for (const seconds of ['0', '901', 'NaN']) {
		const cache = create({ JIRO_JIRA_CACHE_SECONDS: seconds });
		await cache.run(call(), catalog);
		assert.equal(cache.stats().entries, 0);
	}
	assert.equal(create().stats().entries, 0);
});

test('only opt-in readers receive the reduced format, plain callers keep the full array', async () => {
	const cache = create();
	const run = task => json(cache.run(task, () => catalog()));
	assert.deepEqual(await run(call()), hints);
	assert.deepEqual(await run(call()), hints);
	assert.equal(cache.stats().hits, 1);
	assert.equal(cache.stats().bytes, JSON.stringify(hints).length);
	assert.deepEqual(fieldHints(fields), hints.fieldHints);
	for (const task of [
		call(undefined, { headers: { 'X-Jiro-Catalog': '0' } }),
		call(undefined, { headers: { 'X-Jiro-Session': 'other' } }),
		call(undefined, { headers: { Range: 'bytes=0-0' } }),
		call(undefined, { query: '?expand=schema' }), { ...call(), auth: undefined }
	]) assert.deepEqual(await run(task), fields);
	const asBytes = value => new TextEncoder().encode(JSON.stringify(value));
	assert.equal(projectCatalog('field', asBytes([{ id: 'a name', name: 'Team', schema: { type: 'team' } }])), undefined);
	assert.equal(projectCatalog('status', asBytes([{ id: '1', name: { accountId: 'other' } }])), undefined);
	assert.equal(projectCatalog('priority', asBytes([{ name: 'X', iconUrl: 'https://example.org/i?secret=x' }])), undefined);
	assert.equal(projectCatalog('field', asBytes({ error: 'invalid' })), undefined);
	assert.equal(projectCatalog('field', asBytes([{ error: 'temporary' }])), undefined);
});

test('partition by origin, client, site, account, session, authorization, representation and exact request', async () => {
	const cache = create({ JIRO_JIRA_CACHE_MIB: '8' });
	const tasks = [call(), ...['origin', 'client', 'site', 'account', 'session', 'version'].map(k => call(undefined, { auth: { [k]: 'second' } })),
		call(undefined, { headers: { Accept: 'application/json' } })];
	await Promise.all(tasks.map(t => cache.run(t, () => catalog())));
	assert.equal(cache.stats().entries, tasks.length);
	assert.equal(cache.stats().joined, 0);
	cache.clear('session-a');
	assert.equal(cache.stats().entries, 1);
	const jql = (body, query) => readKey(call('api/2/search/jql', { method: 'POST', body, query })).key;
	assert.match(jql('private words', '?q=sensitive'), /^[a-f0-9]{64}:[a-f0-9]{64}$/);
	assert.notEqual(jql('A'), jql('B'));
	assert.notEqual(jql('A', '?x=a&x=b'), jql('A', '?x=b&x=a'));
});

test('the cleanup timer cannot retain the request context or its cookies', async t => {
	const context = new AsyncLocalStorage();
	const cache = create();
	const schedule = globalThis.setTimeout;
	const seen = [];
	t.mock.method(globalThis, 'setTimeout', (...args) => {
		seen.push(context.getStore());
		return schedule(...args);
	});
	await context.run({ cookie: 'synthetic' }, () => cache.run(call(), () => catalog()));
	assert.deepEqual(seen, [undefined]);
	cache.clear();
});

test('absolute time, provider limits, idle cleanup, explicit refresh and grant expiry', async t => {
	const now = Date.now();
	t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now });
	const cache = create({ JIRO_JIRA_CACHE_SECONDS: '10' });
	const read = (input = call()) => cache.run(input, () => catalog({ 'cache-control': 'private, max-age=5', age: '2' }));
	await read();
	t.mock.timers.tick(2500);
	await read();
	assert.equal(cache.stats().hits, 1);
	t.mock.timers.tick(500);
	assert.equal(cache.stats().bytes, 0);
	await read();
	await read(call(undefined, { headers: { 'Cache-Control': 'no-cache' } }));
	assert.equal(cache.stats().entries, 0);
	const short = call(undefined, { auth: { until: Date.now() + 800 } });
	await read(short);
	t.mock.timers.tick(800);
	assert.equal(cache.stats().entries, 0);
	assert.equal((await read(short)).status, 401);
	await cache.run(call(), () => catalog());
	t.mock.timers.tick(10_000);
	assert.equal(cache.stats().entries, 0);
});

test('no retention of explicit restrictions, unknown variants, unexpected JSON, errors or cookies', async () => {
	const cache = create();
	for (const headers of [{ 'Cache-Control': 'no-store' }, { 'cache-control': 'private, no-cache' },
		{ 'cache-control': 'max-age=0' }, { 'cache-control': 'max-age=3, max-age=2' }, { age: 'invalid' },
		{ pragma: 'no-cache' }, { expires: '0' }, { 'set-cookie': 'id=secret' }, { vary: '*' }, { vary: 'Cookie' }]) {
		await cache.run(call(), () => catalog(headers));
		assert.equal(cache.stats().entries, 0);
	}
	for (const status of [401, 403, 404, 429, 500, 503]) {
		const res = await cache.run(call(), () => Response.json(fields, { status }));
		assert.equal(res.status, status);
		assert.equal(cache.stats().entries, 0);
	}
	for (const raw of ['<html>', '[]', '{}', '{']) {
		const res = await cache.run(call(), () => new Response(raw, { headers: { 'content-type': 'application/json' } }));
		assert.equal(await res.text(), raw);
		assert.equal(cache.stats().entries, 0);
	}
});

test('permission-sensitive labels require an authenticated 304, never stale on error or denied access', async () => {
	const cache = create();
	const task = call('api/2/status');
	const status = { name: 'Done', id: '3', statusCategory: { key: 'done' } };
	const first = () => Response.json([{ ...status, description: 'private' }], { headers: { ETag: '"current"' } });
	assert.deepEqual(await json(cache.run(task, first)), [status]);
	assert.deepEqual(await json(cache.run(task, tag => {
		assert.equal(tag, '"current"');
		return new Response(null, { status: 304 });
	})), [status]);
	await assert.rejects(cache.run(task, () => { throw Error('offline'); }), /offline/);
	assert.equal((await cache.run(task, () => new Response(null, { status: 503 }))).status, 503);
	await cache.run(task, first);
	assert.equal((await cache.run(task, () => new Response(null, { status: 403 }))).status, 403);
	assert.equal(cache.stats().entries, 0);
	await cache.run(task, () => Response.json([status]));
	assert.equal(cache.stats().entries, 0);
	const type = call('api/2/issuetype');
	await cache.run(type, () => Response.json([{ name: 'Review' }], { headers: { etag: '"a"' } }));
	const value = await json(cache.run(type, tag => tag ? new Response(null, { status: 304, headers: { etag: '"b"' } }) : Response.json([])));
	assert.deepEqual(value, []);
	assert.equal(cache.stats().entries, 0);
});

test('a validator cannot extend retention and a shorter 304 lifetime wins', async t => {
	const now = Date.now();
	t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now });
	for (const [seconds, remaining] of [[1, 1000], [60, 2000]]) {
		const cache = create({ JIRO_JIRA_CACHE_SECONDS: '5' });
		const task = call('api/2/issuetype');
		await cache.run(task, () => Response.json([{ name: 'Task' }], { headers: { etag: '"a"' } }));
		t.mock.timers.tick(3000);
		await cache.run(task, () => new Response(null, { status: 304, headers: { 'cache-control': 'max-age=' + seconds } }));
		assert.equal(cache.stats().hits, 1);
		t.mock.timers.tick(remaining);
		assert.equal(cache.stats().entries, 0);
	}
});

test('a late 304 after expiry needs a fresh response and cannot restore expired content', async t => {
	t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
	const cache = create();
	const task = call('api/2/issuetype');
	await cache.run(task, () => Response.json([{ name: 'Old' }], { headers: { etag: '"a"' } }));
	const reply = Promise.withResolvers();
	const loading = cache.run(task, tag => tag ? reply.promise : Response.json([{ name: 'New' }]));
	await Promise.resolve();
	t.mock.timers.tick(60_001);
	assert.equal(cache.stats().entries, 0);
	reply.resolve(new Response(null, { status: 304 }));
	assert.deepEqual(await json(loading), [{ name: 'New' }]);
	assert.equal(cache.stats().entries, 0);
});

test('provider restrictions apply to followers even when local retention is disabled', async () => {
	const jql = call('api/2/search/jql', { method: 'POST', body: '{"jql":"mine"}' });
	for (const seconds of ['0', '60']) {
		const cache = create({ JIRO_JIRA_CACHE_SECONDS: seconds });
		for (const task of [call('api/2/priority'), jql, call('api/3/issue/ABC-1')]) {
			for (const headers of [{ 'Cache-Control': 'private, no-store' }, { 'cache-control': 'no-cache' },
				{ 'cache-control': 'max-age=0' }, { 'cache-control': 'max-age=2', age: '3' },
				{ 'cache-control': 'no-transform' }, { vary: 'Cookie' }, { 'set-cookie': 'id=secret' }]) {
				let calls = 0;
				const read = () => json(cache.run(task, () => Response.json([{ name: String(++calls) }], { headers })));
				assert.deepEqual(await Promise.all([read(), read()]), [[{ name: '1' }], [{ name: '2' }]]);
				assert.equal(cache.stats().entries, 0);
				assert.equal(cache.stats().joined, 0);
			}
		}
	}
});

test('a restricted error stops followers without copying its body or multiplying retries', async () => {
	const cache = create();
	for (const status of [403, 429, 503]) {
		let calls = 0;
		const read = () => cache.run(call(), () => {
			calls++;
			return Response.json({ detail: 'private' }, { status, headers: { 'cache-control': 'no-store', 'retry-after': '7' } });
		});
		const [leader, follower] = await Promise.all([read(), read()]);
		assert.equal(calls, 1);
		assert.deepEqual(await leader.json(), { detail: 'private' });
		assert.equal(follower.status, status);
		assert.equal(follower.headers.get('retry-after'), '7');
		assert.equal(await follower.text(), '');
	}
});

test('overlapping JQL and issue reads fan out once, no later ticket reuse or retry storm', async () => {
	const cache = create();
	const jql = call('api/2/search/jql', { method: 'POST', body: '{"jql":"mine"}' });
	for (const task of [jql, call('api/3/issue/ABC-1'), call('api/2/project/search'), call('agile/1.0/board')]) {
		for (const status of [200, 401, 403, 429, 503]) {
			let calls = 0;
			const read = () => cache.run(task, () => {
				calls++;
				return Response.json({ calls }, { status, headers: status === 429 ? { 'Retry-After': '8' } : {} });
			});
			for (const res of await Promise.all([read(), read(), read()])) {
				assert.equal(res.status, status);
				if (status === 429) assert.equal(res.headers.get('retry-after'), '8');
				assert.deepEqual(await res.json(), { calls: 1 });
			}
			assert.equal(calls, 1);
			assert.deepEqual(await json(read()), { calls: 2 });
			assert.equal(cache.stats().entries, 0);
		}
	}
});

test('sensitive and unrecognized paths never join, compressed or oversized replies stream intact', async () => {
	const cache = create();
	for (const path of ['api/3/issue/TEST-1/comment', 'servicedeskapi/request/1/comment', 'api/3/mypermissions',
		'api/2/myself', 'api/3/user/search', 'api/3/attachment/content/1', 'api/3/mypreferences']) {
		assert.equal(readKey(call(path)), undefined);
	}
	for (const size of [maxBody - 1, maxBody + 1]) {
		const large = 'A'.repeat(size);
		let calls = 0;
		const read = () => cache.run(call('api/2/issue/T-2'), () => {
			calls++;
			return new Response(large, { headers: { 'Content-Type': 'application/json', 'content-length': '123', 'content-encoding': 'gzip' } });
		});
		const data = await Promise.all([read(), read()]);
		for (const r of data) assert.equal(await r.text(), large);
		assert.equal(calls, size < maxBody ? 1 : 2);
	}
});

test('logout and invalidation during a flight cannot publish stale data or remove the replacement', async () => {
	for (const event of ['logout', 'privacy', 'denied', 'write']) {
		const cache = create();
		let live = true;
		const task = call(undefined, { auth: { active: () => live } });
		const old = Promise.withResolvers();
		let calls = 0;
		const read = cache.run(task, () => ++calls === 1 ? old.promise : Response.json(['fresh']));
		await Promise.resolve();
		if (event === 'logout') {
			live = false;
			cache.clear(task.auth.session);
		} else if (event === 'privacy') cache.clear();
		else if (event === 'denied') await cache.run(call('api/3/mypermissions'), () => new Response(null, { status: 403 }));
		else await cache.run({ ...call('api/3/issue/A-1', { method: 'PUT' }), auth: undefined }, () => new Response(null, { status: 204 }));
		if (live) await cache.run(task, () => catalog());
		old.resolve(Response.json([{ schema: { type: 'team' }, id: 'customfield_999' }]));
		const result = await read;
		if (!live) {
			assert.equal(calls, 1);
			assert.equal(result.status, 401);
			assert.equal(cache.stats().entries, 0);
		} else {
			assert.deepEqual(await result.json(), ['fresh']);
			assert.equal(cache.stats().entries, 1);
			assert.deepEqual(await json(cache.run(task, () => assert.fail('lost replacement'))), hints);
		}
	}
});

test('a replaced credential discards the old response without signing out a valid session', async () => {
	const cache = create();
	let active = true;
	const stale = call('api/2/field', { auth: { active: () => active, sessionAlive: () => true } });
	const reply = Promise.withResolvers();
	const pending = cache.run(stale, () => reply.promise);
	await Promise.resolve();
	active = false;
	cache.clear(stale.auth.session);
	reply.resolve(catalog());
	assert.equal((await pending).status, 503);
	assert.equal(cache.stats().entries, 0);
	assert.deepEqual(await json(cache.run(call(), () => catalog())), hints);
});

test('logout or a second invalidation during a clean retry wins over a late success', async () => {
	for (const logout of [true, false]) {
		const cache = create();
		const original = Promise.withResolvers(), retry = Promise.withResolvers(), started = Promise.withResolvers();
		let live = true;
		const task = call(undefined, { auth: { active: () => live } });
		let calls = 0;
		const pending = cache.run(task, () => {
			if (++calls === 1) return original.promise;
			started.resolve();
			return retry.promise;
		});
		await Promise.resolve();
		cache.clear();
		original.resolve(catalog());
		await started.promise;
		live = !logout;
		cache.clear(task.auth.session);
		retry.resolve(catalog());
		assert.equal((await pending).status, logout ? 401 : 503);
		assert.equal(calls, 2);
		assert.equal(cache.stats().entries, 0);
	}
});

test('an unrelated OAuth denial cannot interrupt another session refreshing directly', async () => {
	const cache = create();
	const response = Promise.withResolvers();
	const first = call(undefined, { headers: { 'cache-control': 'no-cache' } });
	const refresh = cache.run(first, () => response.promise);
	const other = call('api/3/mypermissions', { auth: { session: 'session-b' } });
	await cache.run(other, () => new Response(null, { status: 403 }));
	response.resolve(catalog());
	assert.deepEqual(await json(refresh), fields);
	assert.equal(cache.stats().entries, 0);
});

test('denial for token traffic leaves unrelated OAuth readers alone', async () => {
	const cache = create();
	await cache.run(call(), () => catalog());
	await cache.run({ ...call('api/2/myself'), auth: undefined }, () => new Response(null, { status: 403 }));
	assert.deepEqual(await json(cache.run(call(), () => assert.fail('dropped OAuth entry'))), hints);
});

test('byte budget evicts least recently used entries and bounds pressure from slow reads', async () => {
	const cache = create();
	const data = Array.from({ length: 1550 }, () => ({ name: 'x'.repeat(250) }));
	const load = account => cache.run(call('api/2/priority', { auth: { account } }), () => Response.json(data));
	for (const account of ['A', 'B', 'A', 'C', 'A']) await load(account);
	assert.equal(cache.stats().hits, 2);
	assert.equal(cache.stats().evictions, 1);
	assert.ok(cache.stats().bytes <= 1024 * 1024);
	const gate = Promise.withResolvers();
	const running = [1, 2, 3].map(n => cache.run(call('api/2/issue/T-' + n), () => gate.promise.then(() => Response.json({}))));
	assert.equal(cache.stats().active, 2);
	gate.resolve();
	await Promise.all(running);
	assert.equal(cache.stats().active, 0);
});
