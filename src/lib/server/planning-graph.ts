import { planningKey, planningResource } from '#lib/shared/jira/planning-identity.ts';
import type { ActivityPage, GraphPage, PlanningItem, PlanningKind } from '#lib/shared/jira/planning-directory.ts';
import { boundedBody } from './jira-read.ts';

type Fields = Record<string, unknown>;
type Input = {
	kind: PlanningKind;
	id?: string;
	relatedGoal?: string;
	relatedProject?: string;
	memberKey?: string;
	scope?: 'mine' | 'starred';
	cursor?: string;
};

export class PlanningError extends Error {
	constructor(readonly status: 400 | 403 | 409 | 422 | 502) {
		super('Planning request failed.');
	}
}

export const pageSize = 25;
export const validCloud = (cloud: string) => /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(cloud);
export const object = (v: unknown): v is Fields => !!v && typeof v === 'object' && !Array.isArray(v);
const cursor = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9+_/=:.~-]{1,2048}$/.test(v);

const owner = (v: unknown) => typeof v === 'string' && v !== 'unknown' && /^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$/.test(v);

export function resource(cloud: string, kind: PlanningKind, id: unknown) {
	const match = typeof id === 'string' && planningResource.exec(id);
	if (match && match[1] === cloud && match[2] === kind) return match[3];
}

function parameters(cloud: string, input: unknown, account?: string): Input {
	if (!object(input) || !validCloud(cloud) ||
		Object.keys(input).some(k => !['kind', 'id', 'relatedGoal', 'relatedProject', 'memberKey', 'scope', 'cursor'].includes(k)) ||
		(input.kind !== 'project' && input.kind !== 'goal') ||
		('cursor' in input && !cursor(input.cursor)) ||
		('relatedProject' in input && (input.kind !== 'goal' || !resource(cloud, 'project', input.relatedProject) ||
			'id' in input || 'scope' in input || 'relatedGoal' in input)) ||
		('relatedGoal' in input && !resource(cloud, 'goal', input.relatedGoal)) ||
		('memberKey' in input && (!('relatedGoal' in input) || 'cursor' in input || !planningKey(input.memberKey))) ||
		('scope' in input && ('id' in input || 'relatedGoal' in input || (input.scope !== 'mine' && input.scope !== 'starred'))) ||
		(input.scope === 'mine' && !owner(account)) ||
		('id' in input && ('cursor' in input || 'relatedGoal' in input || !resource(cloud, input.kind, input.id))))
		throw new TypeError('Invalid planning request.');
	return input as Input;
}

// The site comes exclusively from the signed-in grant. Townsquare uses different
// fields for the same concept in each app. Keep the two query shapes explicit.
function query(cloud: string, input: Input, enriched: boolean, account?: string) {
	const { kind, id, relatedGoal, memberKey, scope, cursor } = input;
	const goal = kind === 'goal';
	const goalFields = 'id key name status { value } targetDate { dateRange { end } }';
	if (input.relatedProject) {
		const after = cursor ? 'after: ' + JSON.stringify(cursor) : '';
		return `query PlanningLinks {
			projects_byId(projectId: ${JSON.stringify(input.relatedProject)}) {
				id goals(first: ${pageSize} ${after}) {
					edges { node { ${goalFields} } }
					pageInfo { hasNextPage endCursor }
				}
			}
		}`;
	}
	const fields = goal ? goalFields : 'id key name state { value } dueDate { dateRange { end } }';
	if (id) {
		const detail = goal ? (enriched ? 'description progress { percentage }' : '') : 'description { what why }';
		const optIn = enriched ? '@optIn(to: "Townsquare")' : '';
		return `query PlanningDetail {
			${kind}s_byId(${kind}Id: ${JSON.stringify(id)}) ${optIn} { ${fields} ${detail} }
		}`;
	}

	// Quote TQL strings independently of the enclosing GraphQL string. The owner
	// comes exclusively from the grant and never from the browser's request.
	const filters = ['archived = false'];
	if (scope === 'mine') filters.push('owner = ' + JSON.stringify(account));
	if (scope === 'starred') filters.push('starred = true');

	// Check the source and membership in the same read. A regular child page
	// needs only the source id. A reverse lookup also needs its visible label.
	let source = '';
	if (relatedGoal) {
		source = `source: goals_byId(goalId: ${JSON.stringify(relatedGoal)}) { ${memberKey ? goalFields : 'id'} }`;
		const relation = goal ? 'parentGoal' : 'goal';
		filters.push(relation + ' = ' + JSON.stringify(resource(cloud, 'goal', relatedGoal)));
		if (memberKey) filters.push('key = ' + JSON.stringify(memberKey));
	}
	const after = cursor ? `after: ${JSON.stringify(cursor)}` : '';
	return `query PlanningDirectory {
		${source}
		${kind}s_search(containerId: "ari:cloud:townsquare::site/${cloud}"
			searchString: ${JSON.stringify(filters.join(' AND '))} first: ${pageSize} ${after} sort: [NAME_ASC]) {
			edges { node { ${fields} } }
			pageInfo { hasNextPage endCursor }
		}
	}`;
}

function unavailable(): never {
	throw new Error('Planning data unavailable.');
}

export async function graphRequest(authorization: string, query: string, variables?: Fields) {
	if (!/^Bearer [^\s\x00-\x1F]+$/.test(authorization)) unavailable();
	const response = await fetch('https://api.atlassian.com/graphql', {
		method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000), cache: 'no-store',
		headers: { Authorization: authorization, Accept: 'application/json', 'Content-Type': 'application/json' },
		body: JSON.stringify({ query, variables })
	});
	try {
		if (response.redirected) unavailable();
		if (response.status === 401 || response.status === 403) throw new PlanningError(403);
		if (![200, 400].includes(response.status)) unavailable();
		const bytes = await boundedBody(response);
		if (!bytes) unavailable();
		const body: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
		if (!object(body)) unavailable();
		if (response.status === 400 && !unknownGoalFields(body)) {
			if (body.data == null && Array.isArray(body.errors) && body.errors.length &&
				body.errors.every(validationError)) throw new PlanningError(422);
			unavailable();
		}
		return body;
	} finally {
		void response.body?.cancel().catch(() => {});
	}
}

export function validationError(error: unknown) {
	return object(error) && object(error.extensions) &&
		(error.extensions.code === 'GRAPHQL_VALIDATION_FAILED' || error.extensions.classification === 'ValidationError');
}

// The public Goal examples also show progress and description. If an older
// schema rejects those fields before execution, ask for the core fields once.
// Never use partial results or retry an authorization or resolver error.
function unknownGoalFields({ errors, data }: Fields) {
	return data == null && Array.isArray(errors) && errors.length > 0 && errors.every(error =>
		validationError(error) && typeof error.message === 'string' &&
		/(?:Cannot query field|Field) ['"](?:description|progress|percentage)['"]/.test(error.message));
}

function line(value: unknown, limit: number) {
	if (typeof value !== 'string' || value.length > limit || !value.trim() || /[\x00-\x1F]/.test(value)) unavailable();
	return value.trim();
}

function dateOf(value: unknown) {
	if (value === null) return;
	if (!object(value)) unavailable();
	if (value.dateRange === null) return;
	if (!object(value.dateRange)) unavailable();
	return calendarDay(value.dateRange.end);
}

// Descriptions can be serialized Atlassian documents. Keep text only, never
// arbitrary document attributes, URLs, author records or rendered HTML.
function documentText(node: unknown, depth = 0): string {
	if (!object(node) || depth > 50) unavailable();
	if (node.type === 'text' && typeof node.text === 'string') return node.text;
	if (node.type === 'hardBreak') return '\n';
	if (!Array.isArray(node.content)) return '';
	return node.content.map(child => documentText(child, depth + 1)).join(node.type === 'paragraph' ? '' : '\n');
}

function description(value: unknown, strict = false) {
	if (value === null) return '';
	if (typeof value !== 'string') unavailable();
	const text = value.trim();
	if (!text.startsWith('{') && !(strict && text.startsWith('[{'))) return text;
	let doc: unknown;
	try { doc = JSON.parse(text); } catch { if (strict) unavailable(); }
	if (object(doc) && doc.type === 'doc') return documentText(doc).trim();
	if (strict) unavailable();
	return text;
}

export function planningSummary(cloud: string, input: Input, node: unknown): PlanningItem {
	const { kind, id } = input;
	const goal = kind === 'goal';
	if (!object(node) || typeof node.id !== 'string' || !resource(cloud, kind, node.id) ||
		(id && node.id !== id) || node.id === input.relatedGoal) unavailable();
	const result: PlanningItem = { kind, id: node.id, label: line(node.name, 1024) };
	if (node.key !== null) result.key = line(node.key, 100);
	const state = goal ? node.status : node.state;
	if (state !== null) {
		if (!object(state)) unavailable();
		if (state.value !== null) result.status = line(state.value, 128);
	}
	const date = dateOf(goal ? node.targetDate : node.dueDate);
	if (date) result.targetDate = date;
	return result;
}

function item(cloud: string, input: Input, node: unknown, enriched: boolean): PlanningItem {
	if (!object(node)) unavailable();
	const result = planningSummary(cloud, input, node);
	if (enriched) {
		const text = description(node.description);
		if (text) result.description = text;
		if (node.progress !== null) {
			if (!object(node.progress)) unavailable();
			const fraction = node.progress.percentage;
			if (fraction !== null) {
				if (typeof fraction !== 'number' || !Number.isSafeInteger(Math.round(fraction * 100))) unavailable();
				// Keep the detail readable when a value may already be a percentage.
				if (fraction >= 0 && fraction <= 1) result.progress = Math.round(fraction * 100);
			}
		}
	} else if (input.id && input.kind === 'project' && node.description !== null) {
		if (!object(node.description)) unavailable();
		const parts = [description(node.description.what), description(node.description.why)];
		if (parts.some(Boolean)) result.description = parts.filter(Boolean).join('\n\n');
	}
	return result;
}

function payload(body: Fields) {
	const { data, errors } = body;
	if (!object(data) || ('errors' in body && (!Array.isArray(errors) || errors.length))) unavailable();
	return data;
}

export function connection(result: unknown, previous?: string) {
	if (!object(result) || !Array.isArray(result.edges) || result.edges.length > pageSize || !object(result.pageInfo)) unavailable();
	const { hasNextPage, endCursor } = result.pageInfo;
	if (typeof hasNextPage !== 'boolean' || (endCursor !== null && !cursor(endCursor))) unavailable();
	if (hasNextPage && (!result.edges.length || !endCursor || previous === endCursor)) unavailable();
	const nodes: unknown[] = result.edges.map(edge => edge?.node);
	return { nodes, next: hasNextPage && endCursor ? endCursor : undefined };
}

function page(cloud: string, input: Input, body: Fields, enriched: boolean): GraphPage {
	const data = payload(body);
	if (input.id) return { items: [item(cloud, input, data[input.kind + 's_byId'], enriched)] };
	if (input.relatedGoal && (!object(data.source) || data.source.id !== input.relatedGoal)) unavailable();
	let target = data[input.kind + 's_search'];
	if (input.relatedProject) {
		const project = data.projects_byId;
		if (!object(project) || project.id !== input.relatedProject) unavailable();
		target = project.goals;
	}
	const { nodes, next } = connection(target, input.cursor);
	const items = nodes.map(node => item(cloud, input, node, false));
	if (new Set(items.map(i => i.id)).size !== items.length) unavailable();
	if (input.memberKey) {
		if (next || items.length > 1 || items.some(i => i.key !== input.memberKey)) unavailable();
		const source = item(cloud, { kind: 'goal', id: input.relatedGoal }, data.source, false);
		return items.length ? { items, source } : { items };
	}
	return next ? { items, next } : { items };
}

export async function graphPage(cloud: string, authorization: string, input: unknown, account?: string): Promise<GraphPage> {
	const args = parameters(cloud, input, account);
	try {
		let enriched = args.kind === 'goal' && !!args.id;
		let body = await graphRequest(authorization, query(cloud, args, enriched, account));
		if (enriched && unknownGoalFields(body)) {
			enriched = false;
			body = await graphRequest(authorization, query(cloud, args, enriched, account));
		}
		return page(cloud, args, body, enriched);
	} catch {
		// Network and parse errors can contain fragments of a provider response.
		unavailable();
	}
}

function calendarDay(date: unknown) {
	if (date === null) return;
	if (typeof date !== 'string' || !/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:?\d\d)?)?$/.test(date) ||
		!Number.isFinite(Date.parse(date))) unavailable();
	const day = date.slice(0, 10);
	if (new Date(day).toISOString().slice(0, 10) !== day) unavailable();
	return day;
}

// These are independent, opt-in connections. A missing experimental field or a
// denied section cannot prevent the user from reading the item's core details.
export async function graphActivity(cloud: string, authorization: string, input: unknown): Promise<ActivityPage> {
	if (!object(input) || Object.keys(input).some(k => !['kind', 'id', 'section', 'cursor'].includes(k)) ||
		(input.section !== 'updates' && !(input.kind === 'project' && input.section === 'risks')))
		throw new TypeError('Invalid planning activity request.');
	const { kind, id } = parameters(cloud, { kind: input.kind, id: input.id });
	const { section, cursor: previous } = input;
	if (previous !== undefined && !cursor(previous)) throw new TypeError('Invalid planning cursor.');
	const risks = section === 'risks';
	const after = previous ? ' after: ' + JSON.stringify(previous) : '';
	const document = `query PlanningActivity {
		${kind}s_byId(${kind}Id: ${JSON.stringify(id)}) @optIn(to: "Townsquare") {
			id
			${section}(${risks ? 'isResolved: false ' : ''}first: ${pageSize}${after}) {
				edges { node { ${risks ? 'summary description' : 'id summary creationDate'} } }
				pageInfo { hasNextPage endCursor }
			}
		}
	}`;
	try {
		const data = payload(await graphRequest(authorization, document));
		const source = data[kind + 's_byId'];
		if (!object(source) || source.id !== id) unavailable();
		const { nodes, next } = connection(source[section], previous);
		const ids = new Set<string>();
		const notes = nodes.map(node => {
			if (!object(node)) unavailable();
			const summary = description(node.summary, true);
			if (!summary) unavailable();
			if (risks) {
				const detail = description(node.description, true);
				return detail ? { summary, description: detail } : { summary };
			}
			// Update IDs are opaque and only used for duplicate detection. Reject
			// an explicit ARI from a different site or product, never return the ID.
			const key = line(node.id, 512);
			const match = /^(?:ari:cloud:townsquare:([\da-f-]+):(?:(goal|project)-)?update\/)?[\w-]+$/i.exec(key);
			if (!match || (match[1] && match[1] !== cloud) || (match[2] && match[2] !== kind) || ids.has(key)) unavailable();
			ids.add(key);
			const date = calendarDay(node.creationDate);
			return date ? { summary, date } : { summary };
		});
		return next ? { notes, next } : { notes };
	} catch {
		unavailable();
	}
}
