import assert from 'node:assert/strict';
import { SCOPES } from '../src/lib/shared/jira/oauth.ts';

// Invoked by oauth.mjs against the built app with its synthetic Atlassian provider.
export async function checkPlanning({ login, request, cookie, sessionGrant, tenant, host, site, planning }) {
	const account = 'planner';
	assert.doesNotMatch(SCOPES, /read:goal:goals|read:project:projects/);
	const scopes = SCOPES + ' read:goal:goals read:project:projects write:goal:goals write:project:projects read:cmdb-object:jira read:page:confluence';
	const features = { planning: true, write: true, assets: true, issueWrites: true, confluence: true, renew: false };
	const options = async headers => (await (await request('oauth', 'GET', undefined, headers)).json()).features;
	const proxy = 'jira/' + host + '/api/2/issue/ABC-1';
	const goal = { kind: 'goal' };
	const nodes = {
		goals_search: { id: 'ari:cloud:townsquare:' + tenant + ':goal/G-1', key: 'G-1', name: 'Faster support',
			status: { value: 'on_track' }, targetDate: null },
		projects_search: { id: 'ari:cloud:townsquare:' + tenant + ':project/P-2', key: 'P-2', name: 'Triage',
			state: { value: 'in_progress' }, dueDate: null }
	};
	const start = (headers, proof = { site, account }) => request('oauth', 'POST', proof, headers);
	const read = (headers, body = goal) => request('planning', 'POST', body, headers);
	const finish = (headers, pending, body = undefined) =>
		request('oauth/finish', 'POST', body, { ...headers, cookie: headers.cookie + '; ' + pending });
	async function consent(headers, code = account, allowed = true) {
		const challenge = await start(headers);
		assert.equal(challenge.status, 200);
		const url = new URL((await challenge.json()).url);
		assert.equal(url.origin, 'https://auth.atlassian.com');
		assert.equal(url.searchParams.get('scope'), scopes);
		const result = code ? 'code=' + code : 'error=access_denied';
		const callback = await request('oauth/callback?' + result + '&state=' + url.searchParams.get('state'),
			'GET', undefined, { cookie: cookie(challenge, '__Host-jiro-flow') });
		assert.equal(callback.headers.get('location'), '/login?oauth=' + (allowed ? 'finish' : 'error'));
		assert.equal(cookie(callback, 'jiro'), undefined);
		const pending = cookie(callback, '__Host-jiro-pending');
		assert.equal(!!pending, allowed);
		return pending;
	}

	const calls = [];
	let rejectProjects = false;
	let onRead;
	planning.graph = async (init, who) => {
		const { query } = JSON.parse(init.body);
		const field = query.includes('goals_search(') ? 'goals_search' : 'projects_search';
		calls.push({ field, auth: new Headers(init.headers).get('authorization') });
		assert.equal(who, account);
		assert.ok(query.includes('ari:cloud:townsquare::site/' + tenant));
		assert.ok(query.includes(field + '('));
		if (onRead) await onRead();
		const data = { [field]: { edges: [{ node: nodes[field] }], pageInfo: { hasNextPage: false, endCursor: null } } };
		if (rejectProjects && field === 'projects_search') return Response.json({ data, errors: [{ message: 'denied' }] });
		return Response.json({ data });
	};

	try {
		planning.scope = SCOPES;
		const first = await login(account);
		const original = await sessionGrant(first);
		assert.equal((await read(first)).status, 404);
		assert.equal((await start(first, { planning: 'goals' })).status, 409);
		const second = await login(account);
		Object.assign(process.env, { JIRO_PLANNING: '1', JIRO_PLANNING_WRITE: '1', JIRO_ASSETS: '1', JIRO_CONFLUENCE: '1' });
		assert.equal((await options(first)).renew, true);
		for (const path of ['planning/actions', 'assets', 'confluence'])
			assert.equal((await request(path, 'POST', {}, first)).status, 428);
		assert.equal((await start(first, { site, account: 'different' })).status, 401);
		const other = await sessionGrant(second);
		const stale = { ...first, 'x-jiro-session': second['x-jiro-session'] };
		assert.equal((await start({})).status, 409);
		assert.equal((await start(stale)).status, 409);
		assert.equal((await start(first, 'anywhere')).status, 409);
		assert.equal((await read(first)).status, 428);
		assert.equal((await read(stale)).status, 401);

		planning.scope = scopes.replace('write:jira-work ', '');
		await consent(first, account, false);
		planning.scope = scopes;
		for (const code of ['', 'different', 'wrong']) await consent(first, code, false);
		assert.equal((await finish(second, await consent(first))).status, 401);
		const changed = await consent(first);
		delete process.env.JIRO_PLANNING_WRITE;
		assert.equal((await finish(first, changed)).status, 401);
		process.env.JIRO_PLANNING_WRITE = '1';
		assert.equal(calls.length, 0);

		// A user's lack of access to a single product must not break signing in to Jira.
		rejectProjects = true;
		const fresh = await login(account, scopes);
		assert.deepEqual(await options(fresh), features);
		assert.equal(calls.length, 0);
		assert.deepEqual(await sessionGrant(first), original);
		assert.deepEqual(await sessionGrant(second), other);
		assert.deepEqual(await (await request(proxy, 'GET', undefined, first)).json(), { who: account });
		assert.equal((await read(first)).status, 428);

		rejectProjects = false;
		const pending = await consent(first);
		const done = await finish(first, pending);
		assert.equal(done.status, 200);
		assert.equal(cookie(done, 'jiro'), undefined);
		const renewed = await done.json();
		assert.equal(renewed.renewed, true);
		assert.equal(renewed.sessionId, first['x-jiro-session']);
		assert.equal(renewed.user.id, account);
		assert.deepEqual(await options(first), features);
		assert.equal((await finish(first, pending)).status, 401);
		const { expires, grant } = await sessionGrant(first);
		assert.equal(expires, original.expires);
		assert.notEqual(grant.access, original.grant.access);
		assert.notEqual(grant.refresh, original.grant.refresh);
		assert.deepEqual(grant, { ...original.grant, access: grant.access, refresh: grant.refresh, expires: grant.expires, scope: scopes });
		assert.equal(calls.length, 0);
		delete process.env.JIRO_PLANNING;
		assert.equal((await read(first)).status, 404);
		assert.deepEqual(await (await request(proxy, 'GET', undefined, first)).json(), { who: account });
		process.env.JIRO_PLANNING = '1';
		assert.equal((await read(second)).status, 428);
		assert.equal((await read(stale)).status, 401);
		assert.equal((await read({ ...first, origin: 'https://other.example.org' })).status, 403);
		assert.equal((await read(first, { ...goal, query: 'arbitrary' })).status, 400);
		assert.equal(calls.length, 0);

		const page = await read(first);
		assert.equal(page.headers.get('cache-control'), 'no-store');
		assert.deepEqual(await page.json(), { items: [
			{ kind: 'goal', id: nodes.goals_search.id, key: 'G-1', label: 'Faster support', status: 'on_track' }
		] });
		rejectProjects = true;
		const denied = await read(first, { kind: 'project' });
		assert.equal(denied.status, 502);
		assert.deepEqual(await denied.json(), {});
		assert.equal(calls.length, 2);
		assert.ok(calls.every(call => call.auth === 'Bearer ' + grant.access));
		assert.deepEqual(await (await request(proxy, 'GET', undefined, first)).json(), { who: account });

		// A single signed-in session covers the enabled products, including writes.
		const create = { action: 'create', kind: 'project', name: 'Triage' };
		const action = (headers) => request('planning/actions', 'POST', create, headers);
		const graph = planning.graph;
		const operations = [];
		const authorize = (init, who) => {
			assert.equal(who, account);
			assert.equal(new Headers(init.headers).get('authorization'), 'Bearer ' + grant.access);
		};
		planning.graph = (init, who) => {
			authorize(init, who);
			const { query, variables } = JSON.parse(init.body);
			if (query.includes('projects_create(')) {
				assert.deepEqual(variables.input, { name: 'Triage', containerId: 'ari:cloud:townsquare::site/' + tenant });
				operations.push('create');
				return Response.json({ data: { projects_create: { success: true, errors: [], project: { id: nodes.projects_search.id } } } });
			}
			assert.ok(query.includes('projects_byId('));
			assert.equal(variables.id, nodes.projects_search.id);
			operations.push('verify');
			return Response.json({ data: { projects_byId: { ...nodes.projects_search, isArchived: false } } });
		};
		planning.product = (url, init, who) => {
			authorize(init, who);
			const root = '/ex/jira/' + tenant;
			if (url.pathname === root + '/rest/servicedeskapi/assets/workspace') {
				operations.push('discover');
				return Response.json({ values: [{ workspaceId: tenant }], isLastPage: true });
			}
			if (url.pathname === root + '/jsm/assets/workspace/' + tenant + '/v1/object/aql') {
				operations.push('assets');
				return Response.json({ startAt: 0, isLast: true, values: [{ id: '45', workspaceId: tenant, label: 'Kiosk',
					objectKey: 'IT-45', objectType: { name: 'Device', objectSchemaId: '1' } }] });
			}
			assert.equal(url.pathname, '/ex/confluence/' + tenant + '/wiki/api/v2/pages/12');
			operations.push('preview');
			return Response.json({ id: '12', status: 'current', title: 'Preview',
				body: { atlas_doc_format: { value: JSON.stringify({ type: 'doc', version: 1, content: [] }) } } });
		};
		try {
			assert.equal((await action({ ...first, origin: 'https://other.example.org' })).status, 403);
			assert.equal((await action(stale)).status, 401);
			delete process.env.JIRO_PLANNING_WRITE;
			assert.equal((await action(first)).status, 404);
			process.env.JIRO_PLANNING_WRITE = '1';
			assert.deepEqual(operations, []);
			const responses = [await action(first), await request('assets', 'POST', { query: 'Kiosk', startAt: 0 }, first),
				await request('confluence', 'POST', { id: '12' }, first)];
			assert.deepEqual(operations, ['create', 'verify', 'discover', 'assets', 'preview']);
			for (const response of responses) {
				assert.equal(response.status, 200);
				assert.equal(response.headers.get('cache-control'), 'no-store');
			}
			assert.equal((await responses[0].json()).item.id, nodes.projects_search.id);
			assert.equal((await responses[1].json()).items[0].key, 'IT-45');
			assert.equal((await responses[2].json()).title, 'Preview');
		} finally {
			planning.graph = graph;
			delete planning.product;
		}

		// A logout that wins while GraphQL is in flight must suppress the response.
		onRead = () => request('logout', 'POST', { site, sessionId: first['x-jiro-session'] }, first);
		const late = await read(first);
		assert.equal(late.status, 401);
		assert.deepEqual(await late.json(), {});
		assert.equal(await sessionGrant(first), undefined);
		assert.deepEqual(await sessionGrant(second), other);
		rejectProjects = false;
		onRead = undefined;

		// A narrower refresh cannot keep exposing write controls or trigger another consent request.
		planning.ttl = 1;
		const limited = await login(account, scopes);
		delete planning.ttl;
		planning.scope = SCOPES;
		assert.deepEqual(await options(limited), { planning: false, write: false, assets: false, confluence: false, renew: true });
		assert.equal((await action(limited)).status, 428);
		assert.deepEqual(await (await request(proxy, 'GET', undefined, limited)).json(), { who: account });
		planning.scope = scopes;
		assert.deepEqual(await options(fresh), features);

		// Hold a refresh until consent has replaced its credentials under the same handle.
		for (const valid of [false, true]) {
			planning.ttl = 120;
			const racing = await login(account, scopes);
			delete planning.ttl;
			const incoming = await consent(racing);
			const began = Promise.withResolvers();
			const response = Promise.withResolvers();
			planning.refresh = () => {
				began.resolve();
				return response.promise;
			};
			const now = Date.now;
			try {
				Date.now = () => now() + 90_000;
				const delayed = request(proxy, 'GET', undefined, racing);
				await Promise.race([began.promise, delayed.then(() => assert.fail('Expected a refresh'))]);
				assert.equal((await finish(racing, incoming)).status, 200);
				const connected = await sessionGrant(racing);
				response.resolve(valid);
				assert.equal((await delayed).status, 200);
				assert.deepEqual(await sessionGrant(racing), connected);
				assert.equal((await read(racing)).status, 200);
			} finally {
				response.resolve(valid);
				Date.now = now;
				delete planning.refresh;
			}
		}
		console.log('Unified OAuth login, session-bound renewal, grant isolation, expiry and native product requests verified.');
	} finally {
		delete process.env.JIRO_PLANNING;
		delete process.env.JIRO_PLANNING_WRITE;
		delete process.env.JIRO_ASSETS;
		delete process.env.JIRO_CONFLUENCE;
		delete planning.graph;
		delete planning.scope;
	}
}
