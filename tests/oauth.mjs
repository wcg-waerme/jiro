// Run with Node 24 after the production build. Use real HTTP, cookies and SQLite, with a synthetic Atlassian provider.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SCOPES } from '../src/lib/shared/jira/oauth.ts';

const dir = await mkdtemp(join(tmpdir(), 'jiro-auth-'));
const origin = 'https://app.example.org';
const host = 'demo.atlassian.net';
const site = 'https://' + host;
const tenant = crypto.randomUUID();
const other = crypto.randomUUID();
const clientSecret = crypto.randomUUID();
Object.assign(process.env, {
	JIRO_JIRA_CACHE_MIB: '8', JIRO_JIRA_CACHE_SECONDS: '60',
	ORIGIN: origin, JIRO_SECRET: crypto.randomUUID(), JIRO_HOSTS: host + ',other.atlassian.net',
	JIRO_OAUTH_SITE: site, JIRO_DATA_DIR: dir, JIRO_OAUTH_CLIENT_ID: 'test', JIRO_OAUTH_CLIENT_SECRET: clientSecret
});
const contentOnly = process.argv.includes('--content');
if (contentOnly) {
	process.env.JIRO_PRIVACY_INVENTORY = '1';
	process.env.JIRO_JIRA_CONTENT_CACHE = 'issues,comments,lists,profiles,images';
} else delete process.env.JIRO_PRIVACY_INVENTORY;
delete process.env.JIRO_PRIVACY_MINIMIZE;
delete process.env.JIRO_READONLY;
delete process.env.JIRO_PLANNING;
delete process.env.JIRO_PLANNING_WRITE;
delete process.env.JIRO_ASSETS;
delete process.env.JIRO_CONFLUENCE;
delete process.env.JIRO_DEMO;
delete process.env.JIRO_PRIVACY_REPORTING;
const { handler } = await import('../build/handler.js');
const server = createServer(handler).listen(0, '127.0.0.1');
await once(server, 'listening');
const direct = fetch;
let exchange = 0, refreshed = 0, shared = true, revoked = false, writes = 0;
const accounts = new Map();
let readFixture;
const planning = {};
const filter = { id: '32', name: 'Sprint', owner: { accountId: 'owner' }, jql: 'status = Open' };

globalThis.fetch = async (target, init) => {
	const url = new URL(target);
	if (url.origin === site || url.origin === 'https://other.atlassian.net') {
		const header = new Headers(init.headers).get('authorization');
		assert.ok(header.startsWith('Basic '));
		const who = Buffer.from(header.slice(6), 'base64').toString().split(':')[1];
		if (who === 'expired') return new Response(null, { status: 401 });
		if (url.pathname === '/rest/api/2/myself') return Response.json({ displayName: who, accountId: who });
		return Response.json({ who, token: true });
	}
	if (url.href === 'https://auth.atlassian.com/oauth/token') {
		assert.equal(init.redirect, 'error');
		const body = JSON.parse(init.body);
		assert.equal(body.client_secret, clientSecret);
		const refresh = body.grant_type === 'refresh_token';
		const who = refresh ? accounts.get(body.refresh_token) : body.code;
		if (refresh) {
			refreshed++;
			accounts.delete(body.refresh_token);
			if (planning.refresh && !(await planning.refresh())) return Response.json({ error: 'invalid_grant' }, { status: 400 });
			await new Promise((ok) => setTimeout(ok, 30));
		} else exchange++;
		const access_token = crypto.randomUUID(), refresh_token = crypto.randomUUID();
		accounts.set(access_token, who);
		accounts.set(refresh_token, who);
		return Response.json({ access_token, refresh_token, scope: planning.scope, expires_in: !refresh && who === 'owner' ? 1 : planning.ttl ?? 3600 });
	}
	assert.equal(url.origin, 'https://api.atlassian.com');
	const who = accounts.get(new Headers(init.headers).get('authorization').slice(7));
	assert.ok(who);
	if (url.pathname === '/oauth/token/accessible-resources') {
		return Response.json([{ url: 'https://other.atlassian.net', id: other, scopes: ['read:jira-work'] },
			...who === 'wrong' ? [] : [{ url: site, id: who === 'second' ? other : tenant, scopes: ['read:jira-work'] }]]);
	}
	if (url.pathname === '/graphql' && planning.graph) return planning.graph(init, who);
	if (planning.product && !url.pathname.endsWith('/myself')) {
		const response = await planning.product(url, init, who);
		if (response) return response;
	}
	const prefix = '/ex/jira/' + (who === 'second' ? other : tenant) + '/rest/';
	assert.ok(url.pathname.startsWith(prefix));
	const path = url.pathname.slice(prefix.length);
	if (readFixture) {
		const response = await readFixture(path, init, who, url);
		if (response) return response;
	}
	if (path === 'api/3/myself') return Response.json({ displayName: who, accountId: who,
		avatarUrls: { '48x48': 'https://example.invalid/avatar' } });
	if (path === 'greenhopper/1.0/rapid/charts/velocity') {
		assert.equal(init.method, 'GET');
		assert.equal(init.redirect, 'manual');
		if (who === 'guest') return new Response(null, { status: 403 });
		if (url.search !== '?rapidViewId=7') return Response.json({ changed: true });
		return Response.json({ sprints: [], velocityStatEntries: {} });
	}
	if (path.startsWith('api/3/filter/')) {
		const value = { ...filter, sharePermissions: shared === true ? [{ type: 'group' }] : shared === 'public' ? [{ type: 'global' }] : [],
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
const sessionExpiry = async headers => (await sessionGrant(headers))?.expires;
async function sessionGrant(headers) {
	const { unseal } = await import('../src/lib/server/seal.ts');
	const sessions = JSON.parse(await unseal(decodeURIComponent(headers.cookie.slice('jiro='.length)), process.env.JIRO_SECRET));
	const selected = sessions.find(s => s.sessionId === headers['x-jiro-session']);
	assert.ok(selected?.oauth);
	const db = new DatabaseSync(join(dir, 'grants.sqlite'), { readOnly: true });
	try {
		const row = db.prepare('SELECT expires, data FROM grants WHERE handle = ?').get(selected.token);
		if (row) return { expires: row.expires, grant: JSON.parse(await unseal(row.data, process.env.JIRO_SECRET)) };
	} finally { db.close(); }
}

async function login(account, expected = SCOPES) {
	const start = await request('oauth', 'POST');
	const location = new URL((await start.json()).url);
	assert.equal(location.origin, 'https://auth.atlassian.com');
	assert.equal(location.searchParams.get('scope'), expected);
	const scopes = location.searchParams.get('scope').split(' ');
	for (const scope of ['offline_access', 'read:jql:jira', 'read:project-category:jira', 'write:project-role:jira', 'delete:project-role:jira'])
		assert.ok(scopes.includes(scope));
	assert.ok(!scopes.includes('manage:jira-configuration'));
	assert.equal(location.searchParams.get('redirect_uri'), origin + '/api/oauth/callback');
	const headers = { cookie: cookie(start, '__Host-jiro-flow') };
	const back = 'oauth/callback?code=' + account + '&state=' + location.searchParams.get('state');
	const before = exchange;
	assert.equal((await request(back + 'x', 'GET', undefined, headers)).headers.get('location'), '/login?oauth=error');
	assert.equal(exchange, before);
	const response = await request(back, 'GET', undefined, headers);
	if (account === 'wrong' || account === 'unknown') return assert.equal(response.headers.get('location'), '/login?oauth=error');
	assert.equal(response.headers.get('location'), '/login?oauth=finish');
	const pending = { cookie: cookie(response, '__Host-jiro-pending') };
	if (process.env.JIRO_PRIVACY_REPORTING === '1' || process.env.JIRO_PRIVACY_INVENTORY === '1' || process.env.JIRO_PRIVACY_MINIMIZE === '1') {
		const db = new DatabaseSync(join(dir, 'grants.sqlite'), { readOnly: true });
		try {
			const { unseal } = await import('../src/lib/server/seal.ts');
			const handle = pending.cookie.split('=')[1];
			const row = db.prepare('SELECT data FROM grants WHERE handle = ?').get(handle);
			const saved = JSON.parse(await unseal(row.data, process.env.JIRO_SECRET));
			assert.deepEqual(saved.user, { id: account, name: '' });
		} finally { db.close(); }
	}
	const done = await request('oauth/finish', 'POST', undefined, pending);
	assert.equal((await request('oauth/finish', 'POST', undefined, pending)).status, 401);
	const me = await done.json();
	assert.equal(me.site, site);
	assert.equal(me.user.id, account);
	if (process.env.JIRO_PRIVACY_REPORTING === '1' || process.env.JIRO_PRIVACY_INVENTORY === '1' || process.env.JIRO_PRIVACY_MINIMIZE === '1') assert.deepEqual(me.user, { id: account, name: '' });
	else assert.equal(me.user.name, account);
	assert.equal(me.token, undefined);
	const jar = cookie(done, 'jiro');
	assert.ok(jar.startsWith('jiro=v1.'));
	return { cookie: jar, 'x-jiro-session': me.sessionId };
}

async function checkUpgrade() {
	const proxy = 'jira/' + host + '/api/2/issue/ABC-1';
	const token = (name, target = site, headers) => request('login', 'POST', {
		kind: 'cloud', site: target, email: name + '@example.org', token: name
	}, headers);
	const connect = async (res) => {
		assert.equal(res.status, 200);
		return { cookie: cookie(res, 'jiro'), 'x-jiro-session': (await res.json()).sessionId };
	};
	const account = 'migrating';
	const another = await connect(await token(account, 'https://other.atlassian.net'));
	const first = await connect(await token(account, site, another));
	const second = await connect(await token(account));
	const proof = { site, account };
	assert.deepEqual(await (await request('oauth', 'GET', undefined, first)).json(), { site, upgrade: true, required: false });
	const resume = await request('oauth', 'GET', undefined, { ...first, 'x-jiro-resume': '1' });
	assert.deepEqual((await resume.json()).profile, { account, sessionId: first['x-jiro-session'] });
	assert.deepEqual(await (await request('oauth', 'GET', undefined, { 'x-jiro-resume': '1' })).json(), { site });
	assert.equal((await request('oauth', 'POST', undefined, first)).status, 409);
	assert.equal((await request('oauth', 'POST', { site, account: 'different' }, first)).status, 409);
	assert.equal((await request('oauth', 'POST', proof, { ...first, 'x-jiro-session': 'stale' })).status, 409);

	async function consent(headers, who, expectSuccess = who === account, orphan = false) {
		const start = await request('oauth', 'POST', orphan ? { site, reconnect: true } : proof, headers);
		assert.equal(cookie(start, 'jiro'), undefined);
		const state = new URL((await start.json()).url).searchParams.get('state');
		const back = 'oauth/callback?code=' + who + '&state=' + state;
		const response = await request(back, 'GET', undefined, { cookie: cookie(start, '__Host-jiro-flow') });
		assert.equal(cookie(response, 'jiro'), undefined);
		assert.equal(response.headers.get('location'), '/login?oauth=' + (expectSuccess ? (orphan ? 'finish' : 'upgrade') : 'error'));
		return cookie(response, '__Host-jiro-pending');
	}
	const finish = (headers, pending) => request('oauth/finish', 'POST', proof, { ...headers, cookie: headers.cookie + '; ' + pending });
	// Wrong site, wrong account, denial and a different token session at finish all leave the first one usable.
	for (const who of ['wrong', 'different', '']) assert.equal(await consent(first, who), undefined);
	const stale = await finish(second, await consent(first, account));
	assert.equal(stale.status, 401);
	assert.equal(cookie(stale, 'jiro'), undefined);
	assert.equal((await (await request(proxy, 'GET', undefined, first)).json()).token, true);
	const expired = { cookie: 'jiro=' + encodeURIComponent(JSON.stringify([{ site, kind: 'cloud', email: 'legacy@example.org', token: 'expired' }])) };
	assert.equal(await consent(expired, account, false), undefined);
	assert.equal((await request('oauth', 'POST', { site, reconnect: true }, first)).status, 409);
	assert.equal(await consent(expired, account, false, true), undefined);
	const active = await connect(await finish(first, await consent(first, account)));
	assert.notEqual(active['x-jiro-session'], first['x-jiro-session']);
	assert.deepEqual(await (await request(proxy, 'GET', undefined, active)).json(), { who: account });
	const kept = { ...another, cookie: active.cookie };
	assert.equal((await request(proxy.replace(host, 'other.atlassian.net'), 'GET', undefined, kept)).status, 200);
	for (const old of [first, second]) assert.equal((await request(proxy, 'GET', undefined, old)).status, 401);
	// In a legacy unsealed cookie, an invented account id does not supersede Jira's actual token owner.
	const unsealed = encodeURIComponent(JSON.stringify([{ site, kind: 'cloud', email: 'legacy@example.org', token: account, account: 'different' }]));
	assert.equal((await request(proxy, 'GET', undefined, { cookie: 'jiro=' + unsealed })).status, 401);
	assert.equal((await token(account)).status, 403);
	assert.equal((await token(account, site + '/alias')).status, 400);
	assert.equal((await token('unrelated')).status, 200);
	assert.equal((await token(account, 'https://other.atlassian.net')).status, 200);
	assert.deepEqual(await (await request('oauth', 'GET', undefined, second)).json(), { site, upgrade: true, required: true });
	assert.equal((await (await request('oauth', 'GET', undefined, expired)).json()).reconnect, true);
	const orphan = await consent(expired, account, true, true);
	const resumedProfile = await connect(await request('oauth/finish', 'POST', undefined, { cookie: expired.cookie + '; ' + orphan }));
	assert.equal((await request(proxy, 'GET', undefined, resumedProfile)).status, 200);
	const legacy = await connect(await finish(expired, await consent(expired, account)));
	assert.equal((await request(proxy, 'GET', undefined, legacy)).status, 200);
	const resumed = await connect(await finish(second, await consent(second, account)));
	assert.equal((await request(proxy, 'GET', undefined, resumed)).status, 200);
	await request('logout', 'POST', { site, sessionId: active['x-jiro-session'] }, active);
	assert.equal((await token(account)).status, 403);
	assert.equal((await request(proxy, 'GET', undefined, resumed)).status, 200);
	const source = new DatabaseSync(join(dir, 'upgrades.sqlite'), { readOnly: true });
	source.prepare('VACUUM INTO ?').run(join(dir, 'upgrades-copy.sqlite'));
	source.close();
	const restored = new DatabaseSync(join(dir, 'upgrades-copy.sqlite'), { readOnly: true });
	assert.equal(restored.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
	const markers = restored.prepare('SELECT identity FROM upgrades').all();
	assert.equal(markers.length, 1);
	assert.match(markers[0].identity, /^[a-f0-9]{64}$/);
	restored.close();
}

// Exercise the real compiled proxy, sealed cookies, grant store and logout route together.
async function checkCache() {
	const first = await login('reader'), second = await login('reader'), other = await login('another');
	const base = 'jira/' + host + '/api/2/';
	const fields = (as = first) => request(base + 'field', 'GET', undefined, { ...as, 'x-jiro-catalog': '1' });
	const search = () => request(base + 'search/jql', 'POST', { jql: 'status = Open', fields: ['updated'] }, first);
	let catalogs = 0, searches = 0;
	const started = Promise.withResolvers(), release = Promise.withResolvers();
	readFixture = async (path, init, who) => {
		if (path === 'api/2/field') {
			catalogs++;
			return Response.json([{ id: who === 'reader' ? 'customfield_1' : 'customfield_2', name: 'Team',
				schema: { type: 'team' }, description: 'private label' }]);
		}
		if (path === 'api/2/search/jql') {
			searches++;
			return Response.json({ issues: [], isLast: true });
		}
		if (path === 'api/2/priority') {
			started.resolve();
			await release.promise;
			return Response.json([{ name: 'obsolete' }]);
		}
		if (path === 'api/2/issue/ABC-1' && init.method === 'PUT') return new Response(null, { status: 204 });
		if (path === 'api/2/mypermissions') return new Response(null, { status: 403 });
	};
	try {
		const cold = await fields();
		assert.equal(cold.headers.get('cache-control'), 'no-store');
		const expected = { fieldHints: { team: 'customfield_1', start: null, reviewer: null, sprint: null } };
		assert.deepEqual(await cold.json(), expected);
		assert.deepEqual(await (await fields()).json(), expected);
		assert.equal(catalogs, 1);
		assert.equal((await fields({ ...first, 'x-jiro-session': 'stale' })).status, 401);
		assert.deepEqual(await (await fields(second)).json(), expected);
		assert.equal((await (await fields(other)).json()).fieldHints.team, 'customfield_2');
		assert.equal(catalogs, 3);
		const calls = await Promise.all([search(), search(), search()]);
		for (const res of calls) assert.deepEqual(await res.json(), { issues: [], isLast: true });
		// Transport scheduling determines actual overlap. The unit test forces it.
		const initial = searches;
		assert.ok(initial >= 1 && initial <= calls.length);
		await search();
		assert.equal(searches, initial + 1);
		assert.equal((await request(base + 'mypermissions', 'GET', undefined, first)).status, 403);
		await fields();
		await fields(second);
		assert.equal(catalogs, 4);
		assert.equal((await request(base + 'issue/ABC-1', 'PUT', {}, other)).status, 204);
		await fields();
		assert.equal(catalogs, 5);
		const late = request(base + 'priority', 'GET', undefined, { ...first, 'x-jiro-catalog': '1' });
		await Promise.race([started.promise, late.then(() => assert.fail('priority request bypassed provider'))]);
		assert.equal((await request('logout', 'POST', { site, sessionId: first['x-jiro-session'] }, first)).status, 200);
		release.resolve();
		assert.equal((await late).status, 401);
		assert.equal((await fields()).status, 401);
		console.log('OAuth catalog hits, isolation, live JQL reads, invalidation and concurrent logout verified.');
	} finally {
		release.resolve();
		readFixture = undefined;
	}
}

async function checkOAuth() {
	await checkCache();
	assert.equal((await request('oauth', 'POST', undefined, { origin: 'https://other.example.org' })).status, 403);
	await login('wrong');
	await checkUpgrade();
	const beforeOwner = Date.now();
	const owner = await login('owner'), guest = await login('guest');
	const expires = await sessionExpiry(owner);
	assert.ok(expires >= beforeOwner + 30 * 86_400_000 && expires <= Date.now() + 30 * 86_400_000);
	const proxy = 'jira/' + host + '/api/2/issue/ABC-1';
	const reads = await Promise.all([1, 2, 3].map(() => request(proxy, 'GET', undefined, owner).then((r) => r.json())));
	assert.ok(reads.every((r) => r.who === 'owner'));
	assert.equal(refreshed, 1);
	assert.equal(await sessionExpiry(owner), expires);
	assert.equal((await request(proxy, 'POST', {}, owner)).status, 401);
	assert.equal(writes, 1);
	const charts = 'jira/' + host + '/greenhopper/1.0/rapid/charts/velocity?rapidViewId=';
	const history = await request(charts + '7', 'GET', undefined, owner);
	assert.equal(history.headers.get('cache-control'), 'no-store');
	assert.deepEqual(await history.json(), { sprints: [], velocityStatEntries: {} });
	assert.equal((await request(charts + '7', 'GET', undefined, guest)).status, 403);
	assert.equal((await request(charts + '8', 'GET', undefined, owner)).status, 502);
	assert.equal((await request(charts + '7&extra=1', 'GET', undefined, owner)).status, 400);
	assert.equal((await request(charts + '7', 'POST', {}, owner)).status, 400);
	assert.equal((await request('jira/' + host + '/software/1.0/board/7/sprint/1/issue', 'GET', undefined, owner)).status, 200);
	assert.equal(writes, 1);
	// Upgrade the original sidebar-only schema in place.
	const previous = new DatabaseSync(join(dir, 'views.sqlite'));
	previous.exec('CREATE TABLE views (cloud TEXT, id TEXT, symbol TEXT NOT NULL, revision TEXT NOT NULL, PRIMARY KEY (cloud, id)) STRICT');
	previous.close();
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

	// Default settings and shared sidebar placement are independent. Changing either
	// invalidates a stale editor. Publishing defaults cannot add a star or an icon.
	const defaults = { mode: 'board', group: 'status', facets: ['s:Open'] };
	const layout = { id: view.id, defaults, revision: null };
	for (const invalid of [{ people: ['guest'] }, { facets: ['r:guest'] }, { facets: ['v:guest'] }, { jql: 'text ~ demo' }, { symbol: 'Flag' }]) {
		assert.equal((await team(owner, 'PUT', { ...layout, defaults: { ...defaults, ...invalid } })).status, 400);
	}
	assert.equal((await team(owner, 'PUT', { ...layout, symbol: 'Flag' })).status, 400);
	assert.equal((await team(guest, 'PUT', layout)).status, 403);
	shared = 'public';
	assert.equal((await team(owner, 'PUT', layout)).status, 403);
	assert.equal((await team(owner, 'PUT', view)).status, 403);
	shared = false;
	assert.equal((await team(owner, 'PUT', layout)).status, 403);
	shared = true;
	const initial = await team(owner, 'PUT', layout);
	assert.equal(initial.status, 200);
	const [published] = await (await team(guest)).json();
	assert.equal(published.revision, (await initial.json()).revision);
	assert.deepEqual(published.defaults, defaults);
	assert.equal(published.symbol, undefined);
	assert.equal((await team(owner, 'PUT', layout)).status, 409);
	view.revision = published.revision;
	assert.equal((await team(owner, 'PUT', view)).status, 200);
	assert.equal((await team(owner, 'PUT', { ...layout, revision: published.revision })).status, 409);
	const [listed] = await (await team(guest)).json();
	assert.equal(listed.symbol, 'Flag');
	assert.deepEqual(listed.defaults, defaults);
	// Rehydrate both settings from an actual snapshot. A snapshot grants no access.
	const snapshot = new DatabaseSync(join(dir, 'views.sqlite'));
	snapshot.prepare('VACUUM INTO ?').run(join(dir, 'shared-copy.sqlite'));
	snapshot.exec('DELETE FROM views');
	assert.deepEqual(await (await team(guest)).json(), []);
	snapshot.prepare('ATTACH DATABASE ? AS saved').run(join(dir, 'shared-copy.sqlite'));
	snapshot.exec('INSERT INTO views SELECT * FROM saved.views');
	snapshot.close();
	revoked = true;
	assert.deepEqual(await (await team(guest)).json(), []);
	revoked = false;
	assert.deepEqual(await (await team(guest)).json(), [listed]);
	assert.equal((await team(owner, 'DELETE', { ...view, revision: listed.revision })).status, 200);
	const [unlisted] = await (await team(guest)).json();
	assert.equal(unlisted.symbol, undefined);
	assert.deepEqual(unlisted.defaults, defaults);
	// Hidden defaults remain stored. An existing named criterion needs review.
	assert.deepEqual(await (await request('privacy')).json(), { minimize: false });
	process.env.JIRO_PRIVACY_MINIMIZE = '1';
	assert.deepEqual(await (await request('privacy')).json(), { minimize: true });
	await login('minimize-only');
	assert.equal((await team(guest)).status, 422);
	const inspect = new DatabaseSync(join(dir, 'grants.sqlite'), { readOnly: true });
	try {
		assert.equal(inspect.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name LIKE 'privacy%'").get().n, 0);
	} finally { inspect.close(); }
	delete process.env.JIRO_PRIVACY_MINIMIZE;
	const prefs = (as, scope, edit) => request('personal-settings', edit ? 'PUT' : 'GET', edit, { ...as, 'x-jiro-preference': scope });
	assert.equal((await prefs(owner, 'sidebar')).status, 404);
	process.env.JIRO_PRIVACY_INVENTORY = '1';
	assert.deepEqual(await (await request('privacy')).json(), { minimize: true, personalSync: true });
	const tracked = await login('inventory-only');
	assert.ok(await sessionExpiry(tracked));
	const pins = JSON.stringify([['', ...Array.from({ length: 950 }, (_, i) => 'i-DEMO-' + (i + 1))]]);
	const edit = { revision: null, value: pins };
	assert.equal((await prefs({ ...tracked, origin: 'https://other.invalid' }, 'favorites', edit)).status, 403);
	assert.equal((await prefs({ ...tracked, 'x-jiro-session': 'stale' }, 'favorites')).status, 401);
	assert.equal((await prefs(tracked, 'drafts', edit)).status, 400);
	assert.equal((await prefs(tracked, 'sidebar', { revision: null, value: '{"title":"hello"}' })).status, 400);
	const saved = await prefs(tracked, 'favorites', edit);
	assert.equal(saved.status, 200);
	assert.equal(saved.headers.get('cache-control'), 'no-store');
	assert.equal((await prefs(tracked, 'favorites', edit)).status, 409);
	assert.equal((await (await prefs(guest, 'favorites')).json()).value, null);
	await request('logout', 'POST', { site, sessionId: tracked['x-jiro-session'] }, tracked);
	assert.equal(await sessionExpiry(tracked), undefined);
	assert.equal((await prefs(tracked, 'favorites')).status, 401);
	const again = await login('inventory-only');
	assert.deepEqual(await (await prefs(again, 'favorites')).json(), { ...await saved.json(), value: pins });
	const inventory = new DatabaseSync(join(dir, 'grants.sqlite'), { readOnly: true });
	try {
		const { unseal } = await import('../src/lib/server/seal.ts');
		const rows = inventory.prepare('SELECT data, oldest FROM privacy_subjects').all();
		const subjects = await Promise.all(rows.map(async ({ data }) => JSON.parse(await unseal(data, process.env.JIRO_SECRET))));
		assert.ok(subjects.some(person => person.account === 'inventory-only'));
		assert.ok(rows.every(row => row.oldest > 0 && row.oldest <= Date.now()));
	} finally { inventory.close(); }
	delete process.env.JIRO_PRIVACY_INVENTORY;
	process.env.JIRO_PRIVACY_REPORTING = '1';
	assert.deepEqual(await (await request('privacy')).json(), { minimize: true, personalSync: true });
	await login('unknown');
	await login('minimal');
	assert.equal((await team(guest)).status, 422);
	for (const facet of ['m:Example', 'l:Example', 's:Example', 't:Example', 'j:Example', 'y:Example']) {
		assert.equal((await team(owner, 'PUT', { ...layout, revision: unlisted.revision,
			defaults: { facets: [facet] } })).status, 422);
	}
	const safe = { mode: 'board', facets: ['s:123', 'c:Done'] };
	assert.equal((await team(owner, 'PUT', { ...layout, revision: unlisted.revision, defaults: safe })).status, 200);
	assert.deepEqual((await (await team(guest)).json())[0].defaults, safe);
	delete process.env.JIRO_PRIVACY_REPORTING;
	revoked = true;
	assert.deepEqual(await (await team(guest)).json(), []);
	revoked = false;

	await request('logout', 'POST', { site, sessionId: owner['x-jiro-session'] }, owner);
	assert.equal((await request(proxy, 'GET', undefined, owner)).status, 401);
	console.log('OAuth, token migration, session rotation, team permissions, conflict detection and SQLite snapshot verified.');
}

try {
	if (contentOnly) {
		const { checkContent } = await import('./oauth-content.mjs');
		await checkContent({ login, request, site, host, provider: handler => { readFixture = handler; } });
	} else {
		await checkOAuth();
		const { checkPlanning } = await import('./planning-oauth.mjs');
		await checkPlanning({ login, request, cookie, sessionGrant, tenant, host, site, planning });
	}
} finally {
	globalThis.fetch = direct;
	server.close();
	await rm(dir, { recursive: true, force: true });
}
