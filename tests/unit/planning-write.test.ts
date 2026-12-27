import { afterEach, beforeEach, expect, test } from 'bun:test';
import { goalTypes, planningWrite } from '#lib/server/planning-write.ts';

const cloud = '00000000-0000-0000-0000-000000000001';
const foreign = '00000000-0000-0000-0000-000000000002';
const site = 'ari:cloud:townsquare:' + cloud + ':';
const containerId = 'ari:cloud:townsquare::site/' + cloud;
const auth = 'Bearer synthetic';
const type = {
	id: 'ari:cloud:goal:' + cloud + ':goal-type/activation/type1',
	name: { defaultValue: 'Objective' }, state: 'ENABLED', kind: 'GOAL', requiresParentGoal: false
};
const goal = {
	id: site + 'goal/1', key: 'G-1', name: 'Faster support', status: null, isArchived: false,
	targetDate: { dateRange: { end: '2027-03-31T23:59:59.999-07:00' } }
};
const project = {
	id: site + 'project/2', key: 'P-2', name: 'Triage', isArchived: false,
	state: { value: 'in_progress' }, dueDate: null
};
const create = { action: 'create', kind: 'project', name: project.name };
const createGoal = { action: 'create', kind: 'goal', name: goal.name, goalType: type.id, targetDate: '2027-03-31' };
const edit = { action: 'edit', kind: 'project', name: 'New', id: project.id, previousName: project.name };
const link = { action: 'link', goal: goal.id, project: project.id };
const directory = (items: unknown[], next?: string) => ({
	edges: items.map(node => ({ node })), pageInfo: { hasNextPage: !!next, endCursor: next || null }
});
const relation = (items: unknown[], next?: string) => ({
	goals_byId: goal, projects_byId: { ...project, goals: directory(items, next) }
});
const success = { success: true, errors: null };
const write = (value: unknown, active = () => true) => planningWrite(cloud, auth, value, active);

let original: typeof fetch;
let calls: Request[];
let replies: Response[];

beforeEach(() => {
	original = globalThis.fetch;
	calls = [];
	replies = [];
	globalThis.fetch = (async (url, init) => {
		calls.push(new Request(url, init));
		const reply = replies.shift();
		if (!reply) throw new TypeError('Synthetic network error');
		return reply;
	}) as typeof fetch;
});
afterEach(() => { globalThis.fetch = original; });

function respond(...results: unknown[]) {
	for (const data of results) replies.push(Response.json({ data }));
}

test('rejects foreign sites, unsupported fields, invalid dates and empty changes before any request', async () => {
	for (const input of [
		null, {}, [], { ...link, goal: project.id }, { ...link, project: project.id.replace(cloud, foreign) },
		{ ...create, name: '  ' }, { ...create, name: 'a'.repeat(256) }, { ...create, name: 'A\nB' },
		{ ...create, containerId }, { ...create, targetDate: '2027-02-29' }, { ...create, targetDate: null },
		{ ...create, kind: 'goal' }, { ...createGoal, goalType: type.id.replace(cloud, foreign) },
		{ ...createGoal, parentGoalId: goal.id }, { ...edit, id: goal.id }, { ...edit, targetDate: '2027-03-31' },
		{ ...edit, name: project.name }, { ...edit, previousDate: '' }, { ...edit, archived: true }
	]) await expect(write(input)).rejects.toThrow(TypeError);
	await expect(write(create, () => false)).rejects.toMatchObject({ status: 403 });
	await expect(planningWrite(cloud, 'Basic synthetic', create, () => true)).rejects.toMatchObject({ status: 502 });
	expect(calls).toHaveLength(0);
});

test('accepts only enabled root goal types from this site and checks all pages', async () => {
	const custom = { ...type, id: type.id + '2', name: { value: 'Priority' } };
	respond({ goals_goalTypes: directory([type, { ...type, state: 'DISABLED' }, { ...type, requiresParentGoal: true }], 'more') },
		{ goals_goalTypes: directory([custom, { ...type, kind: 'SUCCESS_MEASURE' }]) });
	expect(await goalTypes(cloud, auth)).toEqual({ types: [
		{ id: type.id, name: 'Objective' }, { id: custom.id, name: 'Priority' }
	] });
	expect((await calls[1].json()).variables).toEqual({ site: containerId, after: 'more' });
	respond({ goals_goalTypes: directory([{ ...type, id: type.id.replace(cloud, foreign) }]) });
	await expect(goalTypes(cloud, auth)).rejects.toMatchObject({ status: 502 });
});

test('creates a goal with the verified type and reads back the calendar day in the provider offset', async () => {
	respond({ goals_goalTypes: directory([type]) }, { goals_create: { ...success, goal: { id: goal.id } } },
		{ goals_byId: { ...goal, privateDetails: 'hidden' } });
	expect(await write(createGoal)).toEqual({ item: {
		id: goal.id, key: goal.key, kind: 'goal', label: goal.name, targetDate: '2027-03-31'
	} });
	const request = calls[1];
	expect(request.url).toBe('https://api.atlassian.com/graphql');
	expect(request.headers.get('authorization')).toBe(auth);
	expect(request.cache).toBe('no-store');
	expect(request.redirect).toBe('error');
	const { query, variables } = await request.json();
	expect(query).toContain('TownsquareGoalsCreateInput!');
	expect(query).toContain('goals_create(input: $input)');
	expect(variables.input).toEqual({
		containerId, name: goal.name, goalTypeId: type.id, targetDate: { date: '2027-03-31', confidence: 'DAY' }
	});
	expect(calls).toHaveLength(3);
});

test('rechecks type selection and the session immediately before mutation', async () => {
	respond({ goals_goalTypes: directory([]) }, { goals_goalTypes: directory([type]) });
	await expect(write(createGoal)).rejects.toMatchObject({ status: 409 });
	await expect(write(createGoal, () => calls.length < 2)).rejects.toMatchObject({ status: 403 });
	expect(calls).toHaveLength(2);
});

test('creates projects with variables only, then reads the exact project from the returned ARI', async () => {
	const name = 'Test " } mutation {';
	respond({ projects_create: { ...success, project } }, { projects_byId: { ...project, name } });
	expect((await write({ ...create, name })).item.label).toBe(name);
	const { query, variables } = await calls[0].json();
	expect(query).not.toContain(name);
	expect(query).toContain('TownsquareProjectsCreateInput!');
	expect(variables.input).toEqual({ containerId, name });
	const read = await calls[1].json();
	expect(read.query).toContain('$id: String!');
	expect(read.variables).toEqual({ id: project.id });
});

test('compares both fields on edit and sends only the changed fields using the correct id', async () => {
	const date = '2027-04-04';
	const changed = { ...goal, targetDate: { dateRange: { end: date } } };
	respond({ projects_byId: project }, { projects_edit: { ...success, project } },
		{ projects_byId: { ...project, name: edit.name } },
		{ goals_byId: goal }, { goals_edit: { ...success, goal } }, { goals_byId: changed });
	expect((await write(edit)).item.label).toBe(edit.name);
	expect((await calls[1].json()).variables.input).toEqual({ id: project.id, name: edit.name });
	const update = { action: 'edit', kind: 'goal', name: goal.name, id: goal.id, previousName: goal.name,
		previousDate: '2027-03-31', targetDate: date };
	expect((await write(update)).item.targetDate).toBe(date);
	expect((await calls[4].json()).variables.input).toEqual({ goalId: goal.id, targetDate: { date, confidence: 'DAY' } });
	respond({ goals_byId: changed }, { projects_byId: { ...project, name: 'Renamed' } });
	await expect(write(update)).rejects.toMatchObject({ status: 409 });
	await expect(write(edit)).rejects.toMatchObject({ status: 409 });
	expect(calls).toHaveLength(8);
});

test('project rename checks its existing date without resending the date', async () => {
	const dated = { ...project, dueDate: { dateRange: { end: '2027-03-31T23:59:59Z' } } };
	const renamed = { ...dated, name: edit.name };
	respond({ projects_byId: dated }, { projects_byId: dated }, { projects_edit: { ...success, project } },
		{ projects_byId: renamed });
	await expect(write(edit)).rejects.toMatchObject({ status: 409 });
	expect((await write({ ...edit, previousDate: '2027-03-31' })).item.targetDate).toBe('2027-03-31');
	expect((await calls[2].json()).variables.input).toEqual({ id: project.id, name: edit.name });
});

test('rejects a stale session after dispatch as unconfirmed and never retries a mutation', async () => {
	respond({ projects_create: { ...success, project } });
	await expect(write(create, () => !calls.length)).rejects.toMatchObject({ status: 502 });
	expect(calls).toHaveLength(1);
});

test('never writes on an incomplete or inconsistent membership check', async () => {
	respond(relation([{ id: goal.id + '2' }], 'a'), relation([{ id: goal.id + '3' }], 'a'),
		relation([{ id: goal.id.replace(cloud, foreign) }]));
	await expect(write(link)).rejects.toMatchObject({ status: 502 });
	await expect(write(link)).rejects.toMatchObject({ status: 502 });
	expect(calls).toHaveLength(3);
});

test('recognizes an existing link on a later page and rejects unreadable or archived targets', async () => {
	respond(relation([{ id: goal.id + '2' }], 'more'), relation([goal]), { ...relation([]), goals_byId: null },
		{ ...relation([]), goals_byId: { ...goal, isArchived: true } },
		{ ...relation([]), projects_byId: { ...project, id: project.id + '3' } });
	expect((await write(link)).item.id).toBe(goal.id);
	await expect(write(link)).rejects.toMatchObject({ status: 403 });
	await expect(write(link)).rejects.toMatchObject({ status: 409 });
	await expect(write(link)).rejects.toMatchObject({ status: 502 });
	expect(calls).toHaveLength(5);
});

test('links via Projects only and requires a fresh read of that exact relationship', async () => {
	const ack = { projects_addGoalLink: { ...success, goal, project } };
	respond(relation([]), ack, relation([goal]), relation([]), ack, relation([]));
	expect((await write(link)).item.id).toBe(goal.id);
	const { query, variables } = await calls[1].json();
	expect(query).toContain('TownsquareProjectsAddGoalLink!');
	expect(query).toContain('projects_addGoalLink(input: $input)');
	expect(variables.input).toEqual({ projectId: project.id, goalId: goal.id });
	await expect(write(link)).rejects.toMatchObject({ status: 502 });
	expect(calls).toHaveLength(6);
});

test('sanitizes denials and leaves ambiguous outcomes unconfirmed without retrying', async () => {
	const errors = [{ message: 'private', extensions: { statusCode: 403 } }];
	const ack = { projects_create: { ...success, project } };
	replies.push(Response.json({ errors }), Response.json({ errors, data: ack }));
	respond({ projects_create: { success: false, errors } }, { projects_create: { ...success, errors, project } },
		{ projects_create: { ...success, project: { id: project.id.replace(cloud, foreign) } } },
		ack, { projects_byId: { ...project, name: 'Other' } }, ack);
	replies.push(new Response(null, { status: 403 }));
	for (const status of [403, 502, 403, 502, 502, 502, 502, 502]) {
		await expect(write(create)).rejects.toMatchObject({ status, message: 'Planning request failed.' });
	}
	expect(calls).toHaveLength(10);
});
