import { assetId, assetWorkspace, type Asset, type AssetsPage } from '#lib/shared/jira/assets.ts';
import { boundedBody } from './jira-read.ts';

type Fields = Record<string, unknown>;
type Input = { id: string; workspaceId?: string } | { query: string; startAt: number };
type Failure = 403 | 404 | 429 | 502;
const pageSize = 25;
const maxOffset = 2_147_483_647;
const object = (v: unknown): v is Fields => !!v && typeof v === 'object' && !Array.isArray(v);

export class AssetsError extends Error {
	readonly status: Failure;
	constructor(status: Failure = 502) {
		super('Assets unavailable.');
		this.status = status;
	}
}

function parameters(input: unknown): Input {
	if (object(input)) {
		const { id, workspaceId } = input;
		if (assetId(id) && Object.keys(input).every(k => k === 'id' || k === 'workspaceId') &&
			(workspaceId === undefined || typeof workspaceId === 'string' && assetWorkspace.test(workspaceId)))
			return { id, workspaceId };
		const { query, startAt = 0 } = input;
		if (Object.keys(input).every(k => k === 'query' || k === 'startAt') &&
			typeof query === 'string' && query.length <= 100 && query.trim().length >= 2 &&
			/^[\p{L}\p{M}\p{N} .,:/@&+_#()'"\-]+$/u.test(query) && /[\p{L}\p{N}]/u.test(query) &&
			typeof startAt === 'number' && Number.isInteger(startAt) && startAt >= 0 && startAt <= maxOffset)
			return { query: query.trim(), startAt };
	}
	throw new TypeError('Invalid Assets request.');
}

async function request(url: string, authorization: string, signal: AbortSignal, qlQuery?: string) {
	const response = await fetch(url, {
		method: qlQuery ? 'POST' : 'GET', redirect: 'error', cache: 'no-store', signal,
		headers: { Authorization: authorization, Accept: 'application/json', ...(qlQuery && { 'Content-Type': 'application/json' }) },
		body: qlQuery ? JSON.stringify({ qlQuery }) : undefined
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
		id: value.id, key: line(value.objectKey, 128), label: line(value.label, 512),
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

export async function assetsPage(cloud: string, authorization: string, input: unknown): Promise<AssetsPage> {
	const params = parameters(input);
	if (!assetWorkspace.test(cloud) || !/^Bearer [^\s\x00-\x1f]+$/.test(authorization)) throw new AssetsError();
	const site = 'https://api.atlassian.com/ex/jira/' + cloud;
	const signal = AbortSignal.timeout(10_000);
	try {
		const workspaceId = workspace(await request(site + '/rest/servicedeskapi/assets/workspace', authorization, signal));
		const base = site + '/jsm/assets/workspace/' + workspaceId + '/v1/object/';
		if ('id' in params) {
			if (params.workspaceId && params.workspaceId !== workspaceId) throw new AssetsError(404);
			const body = await request(base + params.id, authorization, signal);
			const item = asset(body, workspaceId);
			if (item.id !== params.id) throw new AssetsError();
			return { items: [{ ...item, created: timestamp(body.created), updated: timestamp(body.updated) }] };
		}

		// Backslashes and placeholders are excluded by parameters. Escape a
		// literal double quote at the AQL layer before JSON encoding.
		const text = '"' + params.query.replaceAll('"', '\\"') + '"';
		const aql = 'Name LIKE ' + text + ' OR Key = ' + text;
		const url = base + 'aql?startAt=' + params.startAt + '&maxResults=' + pageSize + '&includeAttributes=false';
		return page(await request(url, authorization, signal, aql), workspaceId, params.startAt);
	} catch (error) {
		if (error instanceof AssetsError) throw error;
		throw new AssetsError();
	}
}
