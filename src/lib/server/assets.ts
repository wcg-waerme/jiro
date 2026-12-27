import { assetId, assetWorkspace, type Asset, type AssetIssues, type AssetRequest, type AssetsPage } from '#lib/shared/jira/assets.ts';
import { CLOUD_SITE } from '#lib/shared/jira/oauth.ts';
import { planningKey } from '#lib/shared/jira/planning-identity.ts';
import { boundedBody } from './jira-read.ts';

type Fields = Record<string, unknown>;
type Failure = 403 | 404 | 429 | 502;
const pageSize = 25;
const reconcileLimit = 50; // Jira's upper bound for a single reconciled search.
const maxOffset = 2_147_483_647;
const object = (v: unknown): v is Fields => !!v && typeof v === 'object' && !Array.isArray(v);

export class AssetsError extends Error {
	readonly status: Failure;
	constructor(status: Failure = 502) {
		super('Assets unavailable.');
		this.status = status;
	}
}

function parameters(input: unknown): AssetRequest {
	if (object(input)) {
		const { id, workspaceId, anchor, direction, query, startAt = 0 } = input;
		const only = (...keys: string[]) => Object.keys(input).every(k => keys.includes(k));
		if (workspaceId !== undefined && (typeof workspaceId !== 'string' || !assetWorkspace.test(workspaceId)))
			throw new TypeError('Invalid workspace.');
		if (assetId(id) && only('id', 'workspaceId'))
			return { id, workspaceId };
		if (typeof startAt !== 'number' || !Number.isInteger(startAt) || startAt < 0 || startAt > maxOffset)
			throw new TypeError('Invalid page.');
		if (input.browse === true && only('browse', 'startAt')) return { browse: true, startAt };
		if (assetId(anchor) && workspaceId && (direction === 'inbound' || direction === 'outbound') &&
			only('anchor', 'workspaceId', 'direction', 'startAt')) return { anchor, workspaceId, direction, startAt };
		if (only('query', 'startAt') &&
			typeof query === 'string' && query.length <= 100 && query.trim().length >= 2 &&
			/^[\p{L}\p{M}\p{N} .,:/@&+_#()'"\-]+$/u.test(query) && /[\p{L}\p{N}]/u.test(query))
			return { query: query.trim(), startAt };
	}
	throw new TypeError('Invalid Assets request.');
}

async function request(url: string, authorization: string, signal: AbortSignal, post?: Fields) {
	const response = await fetch(url, {
		method: post ? 'POST' : 'GET', redirect: 'error', cache: 'no-store', signal,
		headers: { Authorization: authorization, Accept: 'application/json', ...(post && { 'Content-Type': 'application/json' }) },
		body: post ? JSON.stringify(post) : undefined
	});
	try {
		if (response.redirected) throw new AssetsError();
		if (response.status === 401 || response.status === 403) throw new AssetsError(403);
		if (response.status === 404 || response.status === 429) throw new AssetsError(response.status);
		if (response.status !== 200) throw new AssetsError();
		const bytes = await boundedBody(response);
		if (!bytes) throw new AssetsError();
		const body: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
		if (!object(body)) throw new AssetsError();
		return body;
	} finally {
		void response.body?.cancel().catch(() => {});
	}
}

// Only discovery chooses the workspace. An issue link may assert the expected
// workspace but can never select one.
function workspace({ values, isLastPage }: Fields) {
	if (!Array.isArray(values) || isLastPage !== true) throw new AssetsError();
	if (!values.length) throw new AssetsError(404);
	const [entry] = values;
	if (values.length !== 1 || !object(entry) || typeof entry.workspaceId !== 'string' || !assetWorkspace.test(entry.workspaceId))
		throw new AssetsError();
	return entry.workspaceId;
}

function line(value: unknown, limit: number) {
	if (typeof value !== 'string' || value.length > limit || !value.trim() || /[\x00-\x1f\x7f]/.test(value))
		throw new AssetsError();
	return value.trim();
}

function timestamp(value: unknown) {
	if (value == null) return;
	if (typeof value !== 'string' || value.length > 35 || !/^\d{4}-\d\d-\d\dT/.test(value) || !Number.isFinite(Date.parse(value)))
		throw new AssetsError();
	return new Date(value).toISOString();
}

// Keep a narrow projection even for GET object, which can include attributes,
// references and avatar credentials that must never reach the browser.
function asset(value: unknown, workspaceId: string): Asset {
	if (!object(value) || value.workspaceId !== workspaceId || !assetId(value.id) ||
		('globalId' in value && value.globalId !== workspaceId + ':' + value.id)) throw new AssetsError();
	const type = value.objectType;
	if (!object(type) || !assetId(type.objectSchemaId) || ('workspaceId' in type && type.workspaceId !== workspaceId))
		throw new AssetsError();
	return {
		id: value.id, workspaceId, key: line(value.objectKey, 128), label: line(value.label, 512),
		type: line(type.displayName ?? type.name, 255), schemaId: type.objectSchemaId
	};
}

function page(body: Fields, workspaceId: string, startAt: number): AssetsPage {
	const { values, isLast } = body;
	// The API reference also shows a string for the last-page flag.
	const last = isLast === true || isLast === 'true';
	if (body.startAt !== startAt || !Array.isArray(values) || values.length > pageSize) throw new AssetsError();
	if (!last && ((isLast !== false && isLast !== 'false') || !values.length || startAt + values.length > maxOffset))
		throw new AssetsError();
	const items = values.map(value => asset(value, workspaceId));
	if (new Set(items.map(item => item.id)).size !== items.length) throw new AssetsError();
	return last ? { items } : { items, next: startAt + items.length };
}

function filter(params: Exclude<AssetRequest, { id: string }>) {
	if ('browse' in params) return 'Key IS NOT EMPTY';
	if ('anchor' in params) {
		// AQL tests each candidate. A source pointing at the anchor has an
		// outbound reference, and appears on the anchor's inbound side.
		const direction = params.direction === 'inbound' ? 'outbound' : 'inbound';
		return 'object HAVING ' + direction + 'References(objectId = ' + params.anchor + ')';
	}
	// parameters excludes backslashes and placeholders. Escape quotes at
	// the AQL layer before JSON encoding.
	const text = '"' + params.query.replaceAll('"', '\\"') + '"';
	return 'Name LIKE ' + text + ' OR Key = ' + text;
}

function client(cloud: string, authorization: string, active: () => boolean) {
	if (!assetWorkspace.test(cloud) || !/^Bearer [^\s\x00-\x1f]+$/.test(authorization)) throw new AssetsError();
	const site = 'https://api.atlassian.com/ex/jira/' + cloud;
	const signal = AbortSignal.timeout(10_000);
	async function read(path: string, body?: Fields) {
		if (!active()) throw new AssetsError(403);
		const result = await request(site + path, authorization, signal, body).catch(error => {
			throw error instanceof AssetsError ? error : new AssetsError();
		});
		if (!active()) throw new AssetsError(403);
		return result;
	}
	async function discover(expected?: string) {
		const workspaceId = workspace(await read('/rest/servicedeskapi/assets/workspace'));
		if (expected && expected !== workspaceId) throw new AssetsError(404);
		const base = '/jsm/assets/workspace/' + workspaceId + '/v1/';
		// Authorize the anchor directly on every request, even if a linked
		// issue or object is more widely visible.
		async function inspect(id: string) {
			const body = await read(base + 'object/' + id);
			const item = asset(body, workspaceId);
			if (item.id !== id) throw new AssetsError();
			return { item, body };
		}
		return { workspaceId, base, inspect };
	}
	return { site, discover, read };
}

export async function assetsPage(cloud: string, authorization: string, input: unknown, active = () => true): Promise<AssetsPage> {
	const params = parameters(input);
	const api = client(cloud, authorization, active);
	const { workspaceId, base, inspect } = await api.discover('workspaceId' in params ? params.workspaceId : undefined);
	if ('id' in params) {
		const { item, body } = await inspect(params.id);
		return { items: [{ ...item, created: timestamp(body.created), updated: timestamp(body.updated) }] };
	}
	if ('anchor' in params) await inspect(params.anchor);
	const url = base + 'object/aql?startAt=' + params.startAt + '&maxResults=' + pageSize + '&includeAttributes=false';
	return page(await api.read(url, { qlQuery: filter(params) }), workspaceId, params.startAt);
}

// Connected tickets can span multiple sites. Ignore provider titles, links
// and allTicketsQuery. Only the user's own Jira search can supply a row.
export async function assetTickets(cloud: string, authorization: string, input: unknown, site: string, active = () => true): Promise<AssetIssues> {
	if (!object(input) || !assetId(input.tickets) || typeof input.workspaceId !== 'string' ||
		!assetWorkspace.test(input.workspaceId) || Object.keys(input).length !== 2) throw new TypeError('Invalid object.');
	if (!CLOUD_SITE.test(site)) throw new AssetsError();
	const api = client(cloud, authorization, active);
	const { workspaceId, base, inspect } = await api.discover(input.workspaceId);
	await inspect(input.tickets);
	const { tickets } = await api.read(base + 'objectconnectedtickets/' + input.tickets + '/tickets');
	if (!Array.isArray(tickets)) throw new AssetsError();
	const candidates = new Map<string, string>();
	let partial = false;
	for (const ticket of tickets) {
		if (!object(ticket) || typeof ticket.cloudId !== 'string' || !assetWorkspace.test(ticket.cloudId)) throw new AssetsError();
		if (ticket.cloudId !== cloud) continue;
		if (ticket.workspaceId !== workspaceId || !assetId(ticket.id) || !Number.isSafeInteger(Number(ticket.id)) ||
			!planningKey(ticket.key) || ('globalId' in ticket && ticket.globalId !== workspaceId + ':' + ticket.id) ||
			('siteUrl' in ticket && ticket.siteUrl !== site && ticket.siteUrl !== site + '/')) throw new AssetsError();
		if (candidates.has(ticket.key) && candidates.get(ticket.key) !== ticket.id) throw new AssetsError();
		if (!candidates.has(ticket.key) && candidates.size === reconcileLimit) {
			partial = true;
			break;
		}
		candidates.set(ticket.key, ticket.id);
	}
	if (!candidates.size) return { issues: [] };
	const result = await api.read('/rest/api/3/search/jql', {
		jql: 'key in (' + [...candidates.keys()].join(',') + ')', fields: ['summary'],
		maxResults: candidates.size, reconcileIssues: [...candidates.values()].map(Number)
	});
	if (!Array.isArray(result.issues) || result.issues.length > candidates.size) throw new AssetsError();
	const issues = result.issues.map(issue => {
		if (!object(issue) || !planningKey(issue.key) || !assetId(issue.id) || candidates.get(issue.key) !== issue.id ||
			!object(issue.fields) || ('cloudId' in issue && issue.cloudId !== cloud)) throw new AssetsError();
		if ('self' in issue && (typeof issue.self !== 'string' ||
			!(issue.self.startsWith(site + '/') || issue.self.startsWith(api.site + '/')))) throw new AssetsError();
		candidates.delete(issue.key);
		return { key: issue.key, summary: line(issue.fields.summary, 512) };
	});
	if (partial || result.isLast === false || result.nextPageToken) return { issues, partial: true };
	return { issues };
}
