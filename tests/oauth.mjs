// Run with Node 24 after the production build. Use real HTTP, cookies and SQLite, with a synthetic Atlassian provider.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const dir = await mkdtemp(join(tmpdir(), 'jiro-auth-'));
const origin = 'https://app.example.org';
const host = 'demo.atlassian.net';
const site = 'https://' + host;
const tenant = crypto.randomUUID();
const other = crypto.randomUUID();
const clientSecret = crypto.randomUUID();
Object.assign(process.env, {
	ORIGIN: origin, JIRO_SECRET: crypto.randomUUID(), JIRO_HOSTS: host,
	JIRO_OAUTH_SITE: site, JIRO_DATA_DIR: dir, JIRO_OAUTH_CLIENT_ID: 'test', JIRO_OAUTH_CLIENT_SECRET: clientSecret
});
delete process.env.JIRO_READONLY;
delete process.env.JIRO_DEMO;
const { handler } = await import('../build/handler.js');
const server = createServer(handler).listen(0, '127.0.0.1');
await once(server, 'listening');
const direct = fetch;
let exchange = 0, refreshed = 0, shared = true, revoked = false, writes = 0;
const accounts = new Map();
const filter = { id: '32', name: 'Sprint', owner: { accountId: 'owner' }, jql: 'status = Open' };

globalThis.fetch = async (target, init) => {
	const url = new URL(target);
	if (url.href === 'https://auth.atlassian.com/oauth/token') {
		assert.equal(init.redirect, 'error');
		const body = JSON.parse(init.body);
		assert.equal(body.client_secret, clientSecret);
		const refresh = body.grant_type === 'refresh_token';
		const who = refresh ? accounts.get(body.refresh_token) : body.code;
		if (refresh) {
			refreshed++;
			accounts.delete(body.refresh_token);
			await new Promise((ok) => setTimeout(ok, 30));
		} else exchange++;
		const access_token = crypto.randomUUID(), refresh_token = crypto.randomUUID();
		accounts.set(access_token, who);
		accounts.set(refresh_token, who);
		return Response.json({ access_token, refresh_token, expires_in: !refresh && who === 'owner' ? 1 : 3600 });
	}
	assert.equal(url.origin, 'https://api.atlassian.com');
	const who = accounts.get(new Headers(init.headers).get('authorization').slice(7));
	assert.ok(who);
	if (url.pathname === '/oauth/token/accessible-resources') {
		return Response.json([{ url: 'https://other.atlassian.net', id: other, scopes: ['read:jira-work'] },
			...who === 'wrong' ? [] : [{ url: site, id: who === 'second' ? other : tenant, scopes: ['read:jira-work'] }]]);
	}
	const prefix = '/ex/jira/' + (who === 'second' ? other : tenant) + '/rest/';
	assert.ok(url.pathname.startsWith(prefix));
	const path = url.pathname.slice(prefix.length);
	if (path === 'api/3/myself') return Response.json({ displayName: who, accountId: who });
	if (path.startsWith('api/3/filter/')) {
		const value = { ...filter, sharePermissions: shared === true ? [{ type: 'group' }] : [],
			editPermissions: shared === 'edit' ? [{ type: 'user' }] : [] };
		if (path.endsWith('/search')) {
			assert.ok(url.searchParams.getAll('id').includes(filter.id));
			assert.ok(url.searchParams.get('expand').split(',').includes('editPermissions'));
			return Response.json({ values: revoked ? [] : [value] });
		}
		return revoked ? new Response(null, { status: 404 }) : Response.json(value);
	}
	if (init.method === 'POST') {
		writes++;
		return new Response(null, { status: 401 });
	}
	return Response.json({ who });
};

const request = (path, method = 'GET', body, headers = {}) => direct('http://127.0.0.1:' + server.address().port + '/api/' + path, {
	method, headers: { origin, 'content-type': 'application/json', ...headers }, redirect: 'manual', body: JSON.stringify(body)
});
const cookie = (res, name) => res.headers.getSetCookie().find((v) => v.startsWith(name + '='))?.split(';')[0];
async function login(account) {
	const start = await request('oauth', 'POST');
	const location = new URL((await start.json()).url);
	assert.equal(location.origin, 'https://auth.atlassian.com');
	assert.equal(location.searchParams.get('redirect_uri'), origin + '/api/oauth/callback');
	const headers = { cookie: cookie(start, '__Host-jiro-flow') };
	const back = 'oauth/callback?code=' + account + '&state=' + location.searchParams.get('state');
	const before = exchange;
	assert.equal((await request(back + 'x', 'GET', undefined, headers)).headers.get('location'), '/login?oauth=error');
	assert.equal(exchange, before);
	const response = await request(back, 'GET', undefined, headers);
	if (account === 'wrong') return assert.equal(response.headers.get('location'), '/login?oauth=error');
	assert.equal(response.headers.get('location'), '/login?oauth=finish');
	const pending = { cookie: cookie(response, '__Host-jiro-pending') };
	const done = await request('oauth/finish', 'POST', undefined, pending);
	assert.equal((await request('oauth/finish', 'POST', undefined, pending)).status, 401);
	const me = await done.json();
	assert.equal(me.site, site);
	assert.equal(me.user.id, account);
	assert.equal(me.token, undefined);
	const jar = cookie(done, 'jiro');
	assert.ok(jar.startsWith('jiro=v1.'));
	return { cookie: jar, 'x-jiro-session': me.sessionId };
}

try {
	assert.equal((await request('oauth', 'POST', undefined, { origin: 'https://other.example.org' })).status, 403);
	await login('wrong');
	const owner = await login('owner'), guest = await login('guest');
	const proxy = 'jira/' + host + '/api/2/issue/ABC-1';
	const reads = await Promise.all([1, 2, 3].map(() => request(proxy, 'GET', undefined, owner).then((r) => r.json())));
	assert.ok(reads.every((r) => r.who === 'owner'));
	assert.equal(refreshed, 1);
	assert.equal((await request(proxy, 'POST', {}, owner)).status, 401);
	assert.equal(writes, 1);
	const team = (as, method = 'GET', body) => request('team-views', method, body, as);
	const view = { id: '32', symbol: 'Flag', revision: null };
	assert.equal((await team({ ...owner, origin: 'https://other.example.org' }, 'PUT', view)).status, 403);
	assert.equal((await team({ ...owner, 'x-jiro-session': guest['x-jiro-session'] })).status, 401);
	assert.equal((await team(guest, 'PUT', view)).status, 403);
	shared = false;
	assert.equal((await team(owner, 'PUT', view)).status, 403);
	shared = true;
	assert.equal((await team(owner, 'PUT', view)).status, 200);
	assert.equal((await team(owner, 'PUT', view)).status, 409);
	assert.deepEqual(await (await team(await login('second'))).json(), []);
	shared = 'edit';
	const [item] = await (await team(guest)).json();
	shared = true;
	assert.equal(item.symbol, 'Flag');
	assert.equal(item.owner, false);
	view.revision = item.revision;
	assert.equal((await team(guest, 'DELETE', view)).status, 403);
	revoked = true;
	assert.deepEqual(await (await team(guest)).json(), []);
	assert.equal((await team(owner, 'DELETE', view)).status, 404);
	revoked = false;
	const db = new DatabaseSync(join(dir, 'views.sqlite'), { readOnly: true });
	db.prepare('VACUUM INTO ?').run(join(dir, 'copy.sqlite'));
	db.close();
	const restored = new DatabaseSync(join(dir, 'copy.sqlite'), { readOnly: true });
	assert.equal(restored.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
	assert.equal(restored.prepare('SELECT symbol FROM views WHERE cloud = ?').get(tenant).symbol, 'Flag');
	restored.close();
	assert.equal((await team(owner, 'PUT', { ...view, symbol: 'Rocket' })).status, 200);
	assert.equal((await team(owner, 'DELETE', view)).status, 409);
	view.revision = (await (await team(owner)).json())[0].revision;
	assert.equal((await team(owner, 'DELETE', view)).status, 200);
	assert.deepEqual(await (await team(guest)).json(), []);
	await request('logout', 'POST', { site, sessionId: owner['x-jiro-session'] }, owner);
	assert.equal((await request(proxy, 'GET', undefined, owner)).status, 401);
	console.log('OAuth, session rotation, team permissions, conflict detection and SQLite snapshot verified.');
} finally {
	globalThis.fetch = direct;
	server.close();
	await rm(dir, { recursive: true, force: true });
}
