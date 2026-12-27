import { afterEach, beforeEach, expect, test } from 'bun:test';
import { graphActivity, graphPage } from '#lib/server/planning-graph.ts';
import { maxBody } from '#lib/server/jira-read.ts';

const cloud = '00000000-0000-0000-0000-000000000001';
const site = 'ari:cloud:townsquare:' + cloud + ':';
const goal = {
	id: site + 'goal/11111111-2222-3333-4444-555555555555', key: 'G-1', name: 'Faster support',
	status: { value: 'on_track' }, targetDate: { dateRange: { end: '2027-03-31' } }
};
const project = {
	id: site + 'project/P-2', key: 'P-2', name: 'Smarter triage',
	state: { value: 'in_progress' }, dueDate: null
};
const child = { ...goal, id: site + 'goal/G-3', key: 'G-3', name: 'Earlier alerts' };
const foreign = goal.id.replace(cloud, '00000000-0000-0000-0000-000000000002');
const auth = 'Bearer synthetic';
const read = (input: unknown) => graphPage(cloud, auth, input);
const directory = (node: unknown) => ({
	edges: [{ node }], pageInfo: { hasNextPage: false, endCursor: null }
});

let original: typeof fetch;
let calls: Request[];
let replies: Response[];

beforeEach(() => {
	original = globalThis.fetch;
	calls = [];
	replies = [];
	globalThis.fetch = (async (url, init) => {
		calls.push(new Request(url, init));
		const response = replies.shift();
		if (!response) throw new Error('Unexpected request');
		return response;
	}) as typeof fetch;
});
afterEach(() => { globalThis.fetch = original; });

async function query(index = 0) {
	const payload = await calls[index].json();
	expect(Object.keys(payload)).toEqual(['query']);
	return payload.query as string;
}

test('reads only one bounded directory page per request using the grant site and no cache', async () => {
	const search = { ...directory({ ...goal, owner: { name: 'Private' } }), pageInfo: { hasNextPage: true, endCursor: 'cDoy' } };
	replies.push(Response.json({ data: { goals_search: search } }), Response.json({ data: { goals_search: directory(child) } }));
	const first = await read({ kind: 'goal' });
	expect(first).toEqual({ items: [{
		kind: 'goal', id: goal.id, key: 'G-1', label: goal.name, status: 'on_track', targetDate: '2027-03-31'
	}], next: 'cDoy' });
	expect(calls).toHaveLength(1);
	const request = calls[0];
	expect(request.url).toBe('https://api.atlassian.com/graphql');
	expect(request.method).toBe('POST');
	expect(request.headers.get('authorization')).toBe(auth);
	expect(request.headers.get('content-type')).toBe('application/json');
	expect(request.redirect).toBe('error');
	expect(request.cache).toBe('no-store');
	const initial = await query();
	expect(initial).toContain('goals_search');
	expect(initial).toContain('ari:cloud:townsquare::site/' + cloud);
	expect(initial).toContain('archived = false');
	expect(initial).toContain('status { value }');
	expect(initial).not.toMatch(/mutation|owner|description|after:/);
	const last = await read({ kind: 'goal', cursor: first.next });
	expect(last.next).toBeUndefined();
	expect(last.items[0].id).toBe(child.id);
	expect(await query(1)).toContain('after: "cDoy"');
});

test('direct Projects and subgoals require the readable source and never match by name', async () => {
	const source = { id: goal.id };
	const data = { source, projects_search: directory(project), goals_search: directory(child) };
	replies.push(Response.json({ data }), Response.json({ data }));
	const related = await read({ kind: 'project', relatedGoal: goal.id });
	expect(related.items).toEqual([{ kind: 'project', id: project.id, key: 'P-2', label: project.name, status: 'in_progress' }]);
	const projects = await query();
	expect(projects).toContain('projects_search');
	expect(projects).toContain('state { value }');
	expect(projects).toContain('source: goals_byId(goalId: "' + goal.id + '") { id }');
	expect(projects).toContain(JSON.stringify('archived = false AND goal = "' + goal.id.split('/')[1] + '"'));
	expect(projects).not.toContain(goal.name);
	expect((await read({ kind: 'goal', relatedGoal: goal.id })).items[0].id).toBe(child.id);
	expect(await query(1)).toContain('parentGoal = ');
	for (const source of [null, {}, { id: foreign }, { id: child.id }]) {
		replies.push(Response.json({ data: { ...data, source } }));
		await expect(read({ kind: 'project', relatedGoal: goal.id })).rejects.toThrow();
	}
});

test('exact details map progress, project date and plain document text without copying provider metadata', async () => {
	const doc = JSON.stringify({ type: 'doc', content: [
		{ type: 'paragraph', content: [{ type: 'text', text: 'Start ' }, { type: 'text', text: 'small.' }] },
		{ type: 'paragraph', content: [{ type: 'mention', attrs: { id: 'hidden' } }, { type: 'text', text: 'Improve.' }] }
	] });
	replies.push(
		Response.json({ data: { goals_byId: { ...goal, progress: { percentage: 0.724 }, description: doc } } }),
		Response.json({ data: { projects_byId: { ...project, description: { what: 'Triage', why: doc }, dueDate: goal.targetDate } } })
	);
	const g = await read({ kind: 'goal', id: goal.id });
	expect(g.items[0].progress).toBe(72);
	expect(g.items[0].description).toBe('Start small.\nImprove.');
	expect(await query()).toContain('goals_byId(goalId: "' + goal.id + '")');
	const p = await read({ kind: 'project', id: project.id });
	expect(p.items[0].targetDate).toBe('2027-03-31');
	expect(p.items[0].description).toBe('Triage\n\nStart small.\nImprove.');
	expect(await query(1)).toContain('projects_byId(projectId: "' + project.id + '")');
});

test('only an unsupported optional goal field can trigger a fresh, smaller read', async () => {
	const errors = [{ message: 'Cannot query field "progress" on type "Goal".', extensions: { code: 'GRAPHQL_VALIDATION_FAILED' } }];
	const data = { goals_byId: goal };
	const input = { kind: 'goal', id: goal.id };
	replies.push(Response.json({ errors }, { status: 400 }), Response.json({ data }));
	const detail = await read(input);
	expect(detail.items[0].label).toBe(goal.name);
	expect(await query()).toContain('progress');
	expect(await query(1)).not.toContain('progress');
	for (const failure of [{ data, errors }, { errors: [{ message: 'missing access' }] }, { errors, data: {} }]) {
		replies.push(Response.json(failure));
		await expect(read(input)).rejects.toThrow('Planning data unavailable.');
	}
	expect(calls).toHaveLength(5);
});

test('no custom GraphQL, foreign sites, session overrides or incompatible inputs reach the gateway', async () => {
	for (const input of [
		null, [], {}, { kind: 'space' }, { kind: 'goal', id: null }, { kind: 'goal', id: project.id },
		{ kind: 'project', id: goal.id }, { kind: 'goal', id: foreign }, { kind: 'goal', id: goal.id + '"}' },
		{ kind: 'goal', relatedGoal: foreign }, { kind: 'project', relatedGoal: project.id },
		{ kind: 'goal', id: goal.id, cursor: 'a' }, { kind: 'project', relatedGoal: goal.id, id: project.id },
		{ kind: 'goal', cursor: 'a'.repeat(2049) }, { kind: 'project', cursor: '") { owner' },
		{ kind: 'goal', cloud }, { kind: 'project', query: 'mutation' }, { kind: 'goal', authorization: auth }
	]) await expect(read(input)).rejects.toThrow(TypeError);
	await expect(graphPage(cloud + '/', auth, { kind: 'goal' })).rejects.toThrow(TypeError);
	await expect(graphPage(cloud, 'Basic synthetic', { kind: 'goal' })).rejects.toThrow();
	expect(calls).toHaveLength(0);
});

test('rejects a wrong, malformed or partially authorized response as a whole', async () => {
	const valid = directory(goal);
	for (const goals_search of [
		null, {}, { ...valid, pageInfo: {} }, { ...valid, pageInfo: { hasNextPage: true, endCursor: null } },
		{ ...valid, pageInfo: { hasNextPage: true, endCursor: 'same' } },
		{ ...valid, edges: [{ node: goal }, { node: goal }] },
		...[
			null, project, { ...goal, id: foreign }, { ...goal, name: '' }, { ...goal, status: {} },
			{ ...goal, targetDate: { dateRange: { end: '2027-02-31' } } }
		].map(node => ({ ...valid, edges: [{ node: child }, { node }] }))
	]) {
		replies.push(Response.json({ data: { goals_search } }));
		await expect(read({ kind: 'goal', cursor: 'same' })).rejects.toThrow();
	}
	for (const goals_byId of [null, { ...child, description: null, progress: null }, { ...goal, description: null, progress: {} },
		{ ...goal, description: null, progress: { percentage: 1e308 } }]) {
		replies.push(Response.json({ data: { goals_byId } }));
		await expect(read({ kind: 'goal', id: goal.id })).rejects.toThrow();
	}
});

test('errors and oversized bodies stay private and are never cached or retried', async () => {
	const data = { goals_search: directory(goal) };
	replies.push(
		Response.json({ data }), Response.json({ data, errors: [{ message: 'sensitive' }] }),
		Response.redirect('https://other.invalid'), Response.json({ data }, { status: 403 }), Response.json({ data }, { status: 400 }),
		Response.json({ data }, { status: 206 }), Response.json({ data, padding: 'x'.repeat(maxBody) }),
		new Response('invalid sensitive body', { headers: { 'Content-Type': 'application/json' } })
	);
	const input = { kind: 'goal' };
	expect((await read(input)).items).toHaveLength(1);
	for (let i = 0; i < 7; i++) await expect(read(input)).rejects.toThrow('Planning data unavailable.');
	expect(calls).toHaveLength(8);
});

const activity = (input: unknown) => graphActivity(cloud, auth, input);
const updates = { kind: 'goal', id: goal.id, section: 'updates' };
const risks = { kind: 'project', id: project.id, section: 'risks' };
const document = JSON.stringify({ type: 'doc', content: [
	{ type: 'paragraph', content: [
		{ type: 'mention', attrs: { id: 'hidden' } },
		{ type: 'text', text: 'Ready', marks: [{ type: 'link', attrs: { href: 'private' } }] }
	] },
	{ type: 'paragraph', content: [{ type: 'text', text: 'Next steps' }] }
] });
const update = { id: site + 'goal-update/update-1', summary: document, creationDate: '2026-12-27T18:20:00.123Z', creator: 'private' };

test('requests one opt-in updates page for exactly the selected goal or project and reduces documents to text', async () => {
	for (const [kind, id] of [['goal', goal.id], ['project', project.id]]) {
		const args = { kind, id, section: 'updates' };
		const page = directory({ ...update, id: site + kind + '-update/update-1' });
		const data = (updates: unknown) => ({ data: { [kind + 's_byId']: { id, updates } } });
		replies.push(
			Response.json(data({ ...page, pageInfo: { hasNextPage: true, endCursor: 'n:2' } })),
			Response.json(data(directory({ id: 'opaque-id', summary: 'Success', creationDate: null })))
		);
		const first = await activity(args);
		expect(first).toEqual({ notes: [{ summary: 'Ready\nNext steps', date: '2026-12-27' }], next: 'n:2' });
		const initial = await query(calls.length - 1);
		expect(initial).toContain(kind + 's_byId(' + kind + 'Id: "' + id + '") @optIn(to: "Townsquare")');
		expect(initial).toContain('updates(first: 25)');
		expect(initial).toContain('id summary creationDate');
		expect(initial).toContain('pageInfo { hasNextPage endCursor }');
		expect(initial).not.toMatch(/after:|creator|owner|author|risks|comments|draft|mutation/);
		expect(await activity({ ...args, cursor: first.next })).toEqual({ notes: [{ summary: 'Success' }] });
		expect(await query(calls.length - 1)).toContain('after: "n:2"');
	}
	expect(calls).toHaveLength(4);
	expect(calls.every(r => r.headers.get('authorization') === auth && r.cache === 'no-store' && r.redirect === 'error')).toBe(true);
});

test('requests only unresolved risks and strips provider and document attributes', async () => {
	const node = { summary: 'Blocked', description: document, owner: 'private' };
	const result = { ...directory(node), pageInfo: { hasNextPage: true, endCursor: 'next' } };
	replies.push(Response.json({ data: { projects_byId: { id: project.id, risks: result } } }));
	expect(await activity({ ...risks, cursor: 'prev' })).toEqual({
		notes: [{ summary: 'Blocked', description: 'Ready\nNext steps' }], next: 'next'
	});
	const q = await query();
	expect(q).toContain('projects_byId(projectId: "' + project.id + '") @optIn(to: "Townsquare")');
	expect(q).toContain('risks(isResolved: false first: 25 after: "prev")');
	expect(q).toContain('node { summary description }');
	expect(q).not.toMatch(/owner|author|updates|mutation/);
});

test('activity requires a valid local source, a supported section and a single opaque cursor', async () => {
	for (const input of [
		null, {}, { kind: 'goal', section: 'updates' }, { ...updates, section: 'risks' }, { ...updates, id: foreign },
		{ ...updates, kind: 'project' }, { ...risks, section: 'comments' }, { ...updates, cursor: '") { author' },
		{ ...updates, relatedGoal: goal.id }, { ...risks, isResolved: true }, { ...updates, query: 'mutation' }
	]) await expect(activity(input)).rejects.toThrow(TypeError);
	await expect(read(updates)).rejects.toThrow(TypeError);
	await expect(graphActivity(cloud, 'Basic synthetic', risks)).rejects.toThrow();
	expect(calls).toHaveLength(0);
});

test('denied, partial, malformed, oversized or wrong-site activity never returns stale or partial notes', async () => {
	const valid = { id: goal.id, updates: directory(update) };
	const data = { goals_byId: valid };
	for (const source of [
		null, { ...valid, id: child.id }, { ...valid, id: foreign }, { id: goal.id, updates: null },
		{ ...valid, updates: { ...valid.updates, pageInfo: { hasNextPage: true, endCursor: 'loop' } } },
		{ ...valid, updates: { ...valid.updates, edges: [{ node: update }, { node: update }] } },
		...[
			null, { ...update, id: '' }, { ...update, id: foreign }, { ...update, id: site + 'project-update/1' },
			{ ...update, creationDate: '2026-02-31' }, { ...update, summary: '{"attrs":{"key":"sensitive"}}' },
			{ ...update, summary: '{"type":"doc","attrs":' }, { ...update, summary: '  ' }
		].map(node => ({ ...valid, updates: directory(node) }))
	]) {
		replies.push(Response.json({ data: { goals_byId: source } }));
		await expect(activity({ ...updates, cursor: 'loop' })).rejects.toThrow('Planning data unavailable.');
	}
	replies.push(Response.json({ data, errors: [{ message: 'sensitive' }] }), Response.json({ data }, { status: 403 }),
		Response.json({ data, padding: 'x'.repeat(maxBody) }));
	const before = calls.length;
	for (let i = 0; i < 3; i++) await expect(activity(updates)).rejects.toThrow('Planning data unavailable.');
	expect(calls).toHaveLength(before + 3);
});

test('personal directories filter on the server account or native star with the same scope on subsequent pages', async () => {
	const account = '712020:11111111-2222-3333-4444-555555555555';
	for (const kind of ['goal', 'project']) {
		const data = { [kind + 's_search']: directory(kind === 'goal' ? goal : project) };
		for (const [scope, filter] of [['mine', 'owner = "' + account + '"'], ['starred', 'starred = true']]) {
			for (const page of [{}, { cursor: 'n:2' }]) {
				replies.push(Response.json({ data }));
				const result = await graphPage(cloud, auth, { kind, scope, ...page }, account);
				expect(result.items[0].kind).toBe(kind);
				expect(JSON.stringify(result)).not.toContain(account);
				const q = await query(calls.length - 1);
				expect(q).toContain(JSON.stringify('archived = false AND ' + filter));
				expect(q.includes('after: "n:2"')).toBe('cursor' in page);
				if (scope === 'starred') expect(q).not.toContain(account);
			}
		}
	}
});

test('unsupported scopes, account overrides and incompatible reverse lookups never reach Atlassian', async () => {
	const mine = { kind: 'goal', scope: 'mine' };
	const member = { kind: 'project', relatedGoal: goal.id, memberKey: 'DES-5' };
	for (const account of [undefined, '', 'unknown', 'x'.repeat(129), 'a\n', 'a\\b', 'x" OR archived = true', 'a b'])
		await expect(graphPage(cloud, auth, mine, account)).rejects.toThrow(TypeError);
	for (const input of [
		{ ...mine, scope: 'all' }, { ...mine, scope: null }, { ...mine, account: 'other' }, { ...mine, id: goal.id },
		{ ...mine, relatedGoal: goal.id }, { ...member, scope: 'starred' }, { ...member, cursor: 'n:2' },
		{ ...member, id: project.id }, { kind: 'project', memberKey: project.key }, { ...member, relatedGoal: foreign },
		...[null, '', 'invalid', 'DES-5" OR archived = true'].map(memberKey => ({ ...member, memberKey }))
	]) await expect(graphPage(cloud, auth, input, 'me')).rejects.toThrow(TypeError);
	expect(calls).toHaveLength(0);
});

test('checks membership and the visible parent goal in one read for linked projects and subgoals', async () => {
	for (const target of [project, child]) {
		const kind = target === project ? 'project' : 'goal';
		const relation = kind === 'project' ? 'goal' : 'parentGoal';
		const input = { kind, relatedGoal: goal.id, memberKey: target.key };
		const source = { ...goal, owner: 'hidden' };
		const connection = kind + 's_search';
		replies.push(Response.json({ data: { source, [connection]: directory(target) } }));
		const result = await read(input);
		expect(result.items[0].id).toBe(target.id);
		expect(result.source).toEqual({ kind: 'goal', id: goal.id, key: goal.key, label: goal.name, status: 'on_track', targetDate: '2027-03-31' });
		const q = await query(calls.length - 1);
		expect(q).toContain('source: goals_byId(goalId: "' + goal.id + '") { id key name status { value } targetDate');
		expect(q).toContain(JSON.stringify('archived = false AND ' + relation + ' = "' + goal.id.split('/')[1] + '" AND key = "' + target.key + '"'));
		const empty = { ...directory(target), edges: [] };
		replies.push(Response.json({ data: { source, [connection]: empty } }));
		expect(await read(input)).toEqual({ items: [] });
	}
	expect(calls).toHaveLength(4);
});

test('reverse lookup rejects unreadable, mismatched and ambiguous relationships', async () => {
	const input = { kind: 'project', relatedGoal: goal.id, memberKey: project.key };
	const valid = { source: goal, projects_search: directory(project) };
	for (const data of [
		{ ...valid, source: null }, { ...valid, source: child }, { ...valid, source: { id: goal.id } },
		{ ...valid, source: { ...goal, id: foreign } }, { ...valid, projects_search: directory({ ...project, key: 'DES-3' }) },
		{ ...valid, projects_search: { ...valid.projects_search, pageInfo: { hasNextPage: true, endCursor: 'more' } } },
		{ ...valid, projects_search: { ...valid.projects_search, edges: [{ node: project }, { node: { ...project, id: site + 'project/P-3' } }] } }
	]) {
		replies.push(Response.json({ data }));
		await expect(read(input)).rejects.toThrow('Planning data unavailable.');
	}
});

test('only unequivocal fractions become percentages and malformed progress is refused', async () => {
	const input = { kind: 'goal', id: goal.id };
	const detail = (percentage: unknown) => Response.json({ data: { goals_byId: { ...goal, description: null, progress: { percentage } } } });
	for (const percentage of [0, 0.6, 1, -0.5, 1.01, 75]) {
		replies.push(detail(percentage));
		const result = (await read(input)).items[0];
		expect(result.label).toBe(goal.name);
		expect(result.progress).toBe(percentage >= 0 && percentage <= 1 ? percentage * 100 : undefined);
	}
	for (const percentage of [false, '0.5', {}]) {
		replies.push(detail(percentage));
		await expect(read(input)).rejects.toThrow('Planning data unavailable.');
	}
});

test('opening a project directly lists its native goals only from that project and site', async () => {
	const input = { kind: 'goal', relatedProject: project.id, cursor: 'next' };
	const response = (id: string, node: unknown) => Response.json({ data: { projects_byId: { id, goals: directory(node) } } });
	replies.push(response(project.id, goal), response(goal.id, goal), response(project.id, { ...goal, id: foreign }));
	expect((await read(input)).items[0].id).toBe(goal.id);
	expect(await query()).toContain('goals(first: 25 after: "next")');
	await expect(read(input)).rejects.toThrow();
	await expect(read(input)).rejects.toThrow();
	for (const change of [{ kind: 'project' }, { relatedProject: foreign }, { relatedGoal: goal.id }, { scope: 'starred' }])
		await expect(read({ ...input, ...change })).rejects.toThrow(TypeError);
	expect(calls).toHaveLength(3);
});
