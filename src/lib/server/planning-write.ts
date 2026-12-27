import type { PlanningAction, PlanningActionResult } from '#lib/shared/jira/planning-actions.ts';
import type { PlanningItem, PlanningKind } from '#lib/shared/jira/planning-directory.ts';
import {
	connection, graphRequest, object, pageSize, PlanningError, planningSummary, resource, validCloud, validationError
} from './planning-graph.ts';

export { PlanningError };

type Fields = Record<string, unknown>;
type GoalType = { id: string; name: string };
type Link = Extract<PlanningAction, { action: 'link' }>;
type Context = { cloud: string; authorization: string; active: () => boolean };

const site = (cloud: string) => 'ari:cloud:townsquare::site/' + cloud;
const label = (v: unknown, limit: number) => typeof v === 'string' && v.length <= limit &&
	v.trim() === v && !!v && !/[\x00-\x1F\x7F]/.test(v);
const date = (v: unknown) => typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) &&
	Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;
const typeId = (cloud: string, v: unknown): v is string => typeof v === 'string' &&
	v.startsWith('ari:cloud:goal:' + cloud + ':goal-type/') &&
	/^ari:cloud:goal:[\da-f-]+:goal-type\/[\w-]{1,128}\/[\w-]{1,128}$/i.test(v);

function valid(cloud: string, input: unknown): input is PlanningAction {
	if (!validCloud(cloud) || !object(input)) return false;
	const only = (...keys: string[]) => Object.keys(input).every(k => k === 'action' || keys.includes(k));
	if (input.action === 'link') {
		return only('goal', 'project') && !!resource(cloud, 'goal', input.goal) && !!resource(cloud, 'project', input.project);
	}
	const { kind, name } = input;
	if ((kind !== 'goal' && kind !== 'project') || !label(name, 255) ||
		('targetDate' in input && !date(input.targetDate))) return false;
	if (input.action === 'create') {
		return kind === 'goal'
			? only('kind', 'name', 'targetDate', 'goalType') && typeId(cloud, input.goalType)
			: only('kind', 'name', 'targetDate');
	}
	return input.action === 'edit' && only('kind', 'id', 'name', 'previousName', 'targetDate', 'previousDate') &&
		!!resource(cloud, kind, input.id) && label(input.previousName, 1024) &&
		(!('previousDate' in input) || date(input.previousDate)) &&
		(!('targetDate' in input) || (kind === 'goal' && input.targetDate !== input.previousDate)) &&
		(name !== input.previousName || 'targetDate' in input);
}

function rejected(errors: unknown): never {
	if (Array.isArray(errors) && errors.length) {
		if (errors.every(validationError)) throw new PlanningError(422);
		const statuses = errors.map(e => e?.extensions?.statusCode);
		if (statuses.every(s => s === 401 || s === 403)) throw new PlanningError(403);
		if (statuses.every(s => s === 409)) throw new PlanningError(409);
		if (statuses.every(s => s === 400 || s === 422)) throw new PlanningError(422);
	}
	throw new PlanningError(502);
}

// Never infer a rejection from an error message or partial data. A field resolver
// can fail after a mutation has committed. Such a result must not invite a retry.
async function data(authorization: string, query: string, variables: Fields) {
	const body = await graphRequest(authorization, query, variables);
	if (body.data == null) rejected(body.errors);
	if (!object(body.data) || ('errors' in body && (!Array.isArray(body.errors) || body.errors.length))) {
		throw new PlanningError(502);
	}
	return body.data;
}

const typesQuery = `query PlanningGoalTypes($site: ID!, $after: String) {
	goals_goalTypes(containerId: $site, first: ${pageSize}, after: $after, includeDisabled: false) {
		edges { node {
			id state kind requiresParentGoal
			name {
				... on TownsquareGoalTypeCustomName { value }
				... on TownsquareLocalizationField { defaultValue }
			}
		} }
		pageInfo { hasNextPage endCursor }
	}
}`;

// Keep lookup work bounded. Never treat a truncated connection as proof that
// a link is missing or that there is only one possible type to auto-select.
const maxPages = 4;

export async function goalTypes(cloud: string, authorization: string): Promise<{ types: GoalType[] }> {
	if (!validCloud(cloud)) throw new TypeError('Invalid planning site.');
	const types: GoalType[] = [];
	let after: string | undefined;
	try {
		for (let page = 0; page < maxPages; page++) {
			const result = await data(authorization, typesQuery, { site: site(cloud), after });
			const { nodes, next } = connection(result.goals_goalTypes, after);
			for (const node of nodes) {
				if (!object(node)) throw new PlanningError(502);
				if (node.state !== 'ENABLED' || node.kind !== 'GOAL' || node.requiresParentGoal !== false) continue;
				const name = object(node.name) && (node.name.value ?? node.name.defaultValue);
				if (!typeId(cloud, node.id) || types.some(t => t.id === node.id) ||
					typeof name !== 'string' || !label(name, 255)) throw new PlanningError(502);
				types.push({ id: node.id, name });
			}
			if (!next) return { types };
			after = next;
		}
		throw new PlanningError(422);
	} catch (error) {
		if (error instanceof PlanningError) throw error;
		throw new PlanningError(502);
	}
}

const fields = {
	goal: 'id key name isArchived status { value } targetDate { dateRange { end } }',
	project: 'id key name isArchived state { value } dueDate { dateRange { end } }'
};

function current(cloud: string, kind: PlanningKind, id: string, node: unknown): PlanningItem {
	if (node === null) throw new PlanningError(403);
	const item = planningSummary(cloud, { kind, id }, node);
	if (!object(node) || typeof node.isArchived !== 'boolean') throw new PlanningError(502);
	if (node.isArchived) throw new PlanningError(409);
	return item;
}

async function read(ctx: Context, kind: PlanningKind, id: string) {
	const query = `query PlanningCheck($id: ${kind === 'goal' ? 'ID' : 'String'}!) {
		${kind}s_byId(${kind}Id: $id) { ${fields[kind]} }
	}`;
	const result = await data(ctx.authorization, query, { id });
	return current(ctx.cloud, kind, id, result[kind + 's_byId']);
}

const linkQuery = `query PlanningCheck($goal: ID!, $project: String!, $after: String) {
	goals_byId(goalId: $goal) { ${fields.goal} }
	projects_byId(projectId: $project) {
		${fields.project}
		goals(first: ${pageSize}, after: $after) {
			edges { node { id } }
			pageInfo { hasNextPage endCursor }
		}
	}
}`;

async function linked(ctx: Context, { goal, project }: Link) {
	let after: string | undefined;
	const ids = new Set<string>();
	for (let page = 0; page < maxPages; page++) {
		const result = await data(ctx.authorization, linkQuery, { goal, project, after });
		const item = current(ctx.cloud, 'goal', goal, result.goals_byId);
		const source = result.projects_byId;
		current(ctx.cloud, 'project', project, source);
		if (!object(source)) throw new PlanningError(502);
		const { nodes, next } = connection(source.goals, after);
		for (const node of nodes) {
			if (!object(node) || typeof node.id !== 'string' || !resource(ctx.cloud, 'goal', node.id) ||
				ids.has(node.id)) throw new PlanningError(502);
			ids.add(node.id);
		}
		if (ids.has(goal)) return item;
		if (!next) return;
		after = next;
	}
	throw new PlanningError(422);
}

const inputs = {
	goals_create: 'TownsquareGoalsCreateInput',
	goals_edit: 'TownsquareGoalsEditInput',
	projects_create: 'TownsquareProjectsCreateInput',
	projects_edit: 'TownsquareProjectsEditInput',
	projects_addGoalLink: 'TownsquareProjectsAddGoalLink'
};

async function mutate(ctx: Context, operation: keyof typeof inputs, input: Fields) {
	const selection = operation === 'projects_addGoalLink' ? 'goal { id } project { id }'
		: operation.startsWith('goals_') ? 'goal { id }' : 'project { id }';
	const query = `mutation PlanningWrite($input: ${inputs[operation]}!) {
		${operation}(input: $input) {
			success errors { extensions { statusCode } } ${selection}
		}
	}`;
	if (!ctx.active()) throw new PlanningError(403);
	const result = await data(ctx.authorization, query, { input });
	const payload = result[operation];
	if (!object(payload) || !ctx.active()) throw new PlanningError(502);
	if (payload.success === false && !payload.goal && !payload.project) rejected(payload.errors);
	if (payload.success !== true || (payload.errors !== null && (!Array.isArray(payload.errors) || payload.errors.length))) {
		throw new PlanningError(502);
	}
	return payload;
}

async function save(ctx: Context, request: PlanningAction): Promise<PlanningActionResult> {
	if (request.action === 'link') {
		const existing = await linked(ctx, request);
		if (existing) return { item: existing };
		const { goal, project } = request;
		const payload = await mutate(ctx, 'projects_addGoalLink', { goalId: goal, projectId: project });
		if (!object(payload.goal) || payload.goal.id !== goal || !object(payload.project) || payload.project.id !== project) {
			throw new PlanningError(502);
		}
		const item = await linked(ctx, request).catch(() => undefined);
		if (!item) throw new PlanningError(502);
		return { item };
	}

	const { kind, action, name, targetDate } = request;
	const input: Fields = {};
	if (action === 'create') {
		input.containerId = site(ctx.cloud);
		input.name = name;
		if (request.kind === 'goal') {
			const { types } = await goalTypes(ctx.cloud, ctx.authorization);
			if (!types.some(t => t.id === request.goalType)) throw new PlanningError(409);
			input.goalTypeId = request.goalType;
		}
	} else {
		const previous = await read(ctx, kind, request.id);
		if (previous.label !== request.previousName || previous.targetDate !== request.previousDate) throw new PlanningError(409);
		input[kind === 'goal' ? 'goalId' : 'id'] = request.id;
		if (previous.label !== name) input.name = name;
	}
	if (targetDate) input.targetDate = { date: targetDate, confidence: 'DAY' };
	const payload = await mutate(ctx, `${kind}s_${action}`, input);
	const node = payload[kind];
	if (!object(node) || typeof node.id !== 'string' || !resource(ctx.cloud, kind, node.id) ||
		(action === 'edit' && request.id !== node.id)) throw new PlanningError(502);
	const item = await read(ctx, kind, node.id).catch(() => undefined);
	if (!item || item.label !== name || (targetDate && item.targetDate !== targetDate)) throw new PlanningError(502);
	return { item };
}

export async function planningWrite(
	cloud: string, authorization: string, input: unknown, active: () => boolean
): Promise<PlanningActionResult> {
	if (!valid(cloud, input)) throw new TypeError('Invalid planning change.');
	try {
		if (!active()) throw new PlanningError(403);
		return await save({ cloud, authorization, active }, input);
	} catch (error) {
		if (error instanceof PlanningError) throw error;
		throw new PlanningError(502);
	}
}
