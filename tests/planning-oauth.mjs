import assert from 'node:assert/strict';
import { SCOPES } from '../src/lib/shared/jira/oauth.ts';

// Invoked by oauth.mjs against the built app with its synthetic Atlassian provider.
export async function checkPlanning({ login, request, cookie, sessionGrant, tenant, host, site, planning }) {
	const account = 'planner';
	assert.doesNotMatch(SCOPES, /read:goal:goals|read:project:projects/);
	const scopes = SCOPES + ' read:goal:goals read:project:projects';
	const proxy = 'jira/' + host + '/api/2/issue/ABC-1';
	const goal = { kind: 'goal' };
	const nodes = {
		goals_search: { id: 'ari:cloud:townsquare:' + tenant + ':goal/G-1', key: 'G-1', name: 'Faster support',
			status: { value: 'on_track' }, targetDate: null },
		projects_search: { id: 'ari:cloud:townsquare:' + tenant + ':project/P-2', key: 'P-2', name: 'Triage',
			state: { value: 'in_progress' }, dueDate: null }
	};
	const start = (headers, planning = 'goals') => request('oauth', 'POST', { planning }, headers);
	const read = (headers, body = goal) => request('planning', 'POST', body, headers);
	const finish = (headers, pending, body = { planning: true }) =>
		request('oauth/finish', 'POST', body, { ...headers, cookie: headers.cookie + '; ' + pending });
	async function consent(headers, code = account, destination = 'goals', allowed = true) {
		const challenge = await start(headers, destination);
		assert.equal(challenge.status, 200);
		const url = new URL((await challenge.json()).url);
		assert.equal(url.origin, 'https://auth.atlassian.com');
		assert.equal(url.searchParams.get('scope'), scopes);
		const result = code ? 'code=' + code : 'error=access_denied';
		const callback = await request('oauth/callback?' + result + '&state=' + url.searchParams.get('state'),
			'GET', undefined, { cookie: cookie(challenge, '__Host-jiro-flow') });
		assert.equal(callback.headers.get('location'), '/login?oauth=' + (allowed ? 'planning' : 'error'));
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
		assert.equal((await start(first)).status, 409);
		process.env.JIRO_PLANNING = '1';
		const second = await login(account); // Same account, independent browser grant, still only baseline scopes.
		const other = await sessionGrant(second);
		const stale = { ...first, 'x-jiro-session': second['x-jiro-session'] };
		assert.equal((await start({})).status, 409);
		assert.equal((await start(stale)).status, 409);
		assert.equal((await start(first, 'anywhere')).status, 409);
		assert.equal((await read(first)).status, 428);
		assert.equal((await read(stale)).status, 401);

		planning.scope = scopes.replace('write:jira-work ', '');
		await consent(first, account, 'goals', false);
		planning.scope = scopes;
		for (const code of ['', 'different', 'wrong']) await consent(first, code, 'goals', false);
		assert.equal((await finish(second, await consent(first))).status, 409);
		assert.equal((await finish(first, await consent(first), null)).status, 401);
		assert.equal(calls.length, 0);

		// Never replace usable Jira credentials with a partial grant or trust data returned alongside errors.
		rejectProjects = true;
		assert.equal((await finish(first, await consent(first))).status, 409);
		assert.deepEqual(calls.splice(0).map(call => call.field).sort(), Object.keys(nodes));
		assert.deepEqual(await sessionGrant(first), original);
		assert.deepEqual(await sessionGrant(second), other);
		assert.deepEqual(await (await request(proxy, 'GET', undefined, first)).json(), { who: account });
		assert.equal((await read(first)).status, 428);

		rejectProjects = false;
		const pending = await consent(first, account, 'projects');
		const done = await finish(first, pending);
		assert.equal(done.status, 200);
		assert.deepEqual(await done.json(), { destination: 'projects' });
		assert.equal(cookie(done, 'jiro'), undefined);
		assert.equal((await finish(first, pending)).status, 409);
		const { expires, grant } = await sessionGrant(first);
		assert.equal(expires, original.expires);
		assert.notEqual(grant.access, original.grant.access);
		assert.notEqual(grant.refresh, original.grant.refresh);
		assert.deepEqual(grant, { ...original.grant, access: grant.access, refresh: grant.refresh, expires: grant.expires, planning: true });
		assert.deepEqual(calls.map(call => call.field).sort(), Object.keys(nodes));
		delete process.env.JIRO_PLANNING;
		assert.equal((await read(first)).status, 404);
		assert.deepEqual(await (await request(proxy, 'GET', undefined, first)).json(), { who: account });
		process.env.JIRO_PLANNING = '1';
		assert.equal((await read(second)).status, 428);
		assert.equal((await read(stale)).status, 401);
		assert.equal((await read({ ...first, origin: 'https://other.example.org' })).status, 403);
		assert.equal((await read(first, { ...goal, query: 'arbitrary' })).status, 400);
		assert.equal(calls.length, 2);

		const page = await read(first);
		assert.equal(page.headers.get('cache-control'), 'no-store');
		assert.deepEqual(await page.json(), { items: [
			{ kind: 'goal', id: nodes.goals_search.id, key: 'G-1', label: 'Faster support', status: 'on_track' }
		] });
		rejectProjects = true;
		const denied = await read(first, { kind: 'project' });
		assert.equal(denied.status, 502);
		assert.deepEqual(await denied.json(), {});
		assert.equal(calls.length, 4);
		assert.ok(calls.every(call => call.auth === 'Bearer ' + grant.access));
		assert.deepEqual(await (await request(proxy, 'GET', undefined, first)).json(), { who: account });

		// A logout that wins while GraphQL is in flight must suppress the response.
		onRead = () => request('logout', 'POST', { site, sessionId: first['x-jiro-session'] }, first);
		const late = await read(first);
		assert.equal(late.status, 401);
		assert.deepEqual(await late.json(), {});
		assert.equal(await sessionGrant(first), undefined);
		assert.deepEqual(await sessionGrant(second), other);
		rejectProjects = false;
		onRead = undefined;

		// Hold a refresh until consent has replaced its credentials under the same handle.
		for (const valid of [false, true]) {
			planning.ttl = 120;
			const racing = await login(account);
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
		console.log('Optional planning consent, grant isolation, absolute expiry and native planning reads verified.');
	} finally {
		delete process.env.JIRO_PLANNING;
		delete planning.graph;
		delete planning.scope;
	}
}
