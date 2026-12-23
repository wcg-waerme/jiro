import { isPersonMention } from '../shared/db/work-data.ts';
import { issueDetailQuery, ordinaryAccess } from '../shared/jira/issue-access.ts';
import type { JiraCall } from './jira-read.ts';

const limits = { issues: 15, lists: 30, comments: 15, profiles: 60, images: 30 };
export type Category = keyof typeof limits;
export type ContentRead = { category: Category; get?: string; parent?: string };
export const contentLifetime = (read: ContentRead) => limits[read.category] * 1000;

export function categories(value = '') {
	const choices = value.split(',').map(s => s.trim());
	return new Set(choices.every(key => Object.hasOwn(limits, key)) ? choices : []);
}

export function allowsContent(read: ContentRead, headers: Headers) {
	const disposition = headers.get('content-disposition');
	return !headers.has('location') && (!disposition || (read.category === 'images' && /^inline(?:\s*;|$)/i.test(disposition))) &&
		!/\bno-transform\b/i.test(headers.get('cache-control') ?? '');
}

// Never apply a GET validator to POST. Only translate bounded search() calls.
// Keep JQL out of the browser URL and retained cache keys.
function listUrl({ body, url }: JiraCall) {
	if (!body?.byteLength || body.byteLength > 4096 || url.includes('?')) return;
	try {
		const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
		const { jql, maxResults, fields, nextPageToken } = data;
		if (Object.keys(data).some(k => !['jql', 'maxResults', 'fields', 'nextPageToken'].includes(k)) ||
			typeof jql !== 'string' || !jql.trim() || maxResults !== 100 || !Array.isArray(fields) ||
			!fields.length || fields.length > 64 || !fields.every(f => typeof f === 'string' && /^[a-zA-Z0-9_]+$/.test(f)) ||
			(nextPageToken !== undefined && (typeof nextPageToken !== 'string' || !nextPageToken))) return;
		const target = new URL(url);
		target.searchParams.set('jql', jql);
		target.searchParams.set('maxResults', String(maxResults));
		// Small lookup queries do not return full rows. Preserve their original POST.
		if (!fields.includes('summary') || !fields.includes('project') || fields.includes('comment')) return;
		target.searchParams.set('fields', [...new Set([...fields, 'security', 'issuerestriction'])].join(','));
		if (nextPageToken) target.searchParams.set('nextPageToken', nextPageToken);
		if (target.href.length <= 2048) return target.href;
	} catch { /* Leave unrecognized requests untouched. */ }
}

// UI opt-ins select a representation. They never convey an authorization decision.
export function contentRead(call: JiraCall, enabled: Set<string>): ContentRead | undefined {
	const { request, path } = call;
	if (!enabled.size || !call.auth || request.headers.has('range') || request.headers.has('x-jiro-media-id')) return;
	const dest = request.headers.get('sec-fetch-dest');
	const workerImage = (!dest || dest === 'empty') && request.headers.get('x-jiro-content') === 'images';
	if (request.method === 'GET' && enabled.has('images') &&
		/^api\/3\/attachment\/(content|thumbnail)\/\d+$/.test(path) &&
		(dest === 'image' || workerImage)) {
		return { category: 'images' };
	}
	const category = request.headers.get('x-jiro-content');
	if (!category || !enabled.has(category)) return;
	if (request.method === 'POST' && category === 'lists' && /^api\/[23]\/search\/jql$/.test(path)) {
		const get = listUrl(call);
		if (get) return { category, get };
	}
	if (request.method !== 'GET') return;
	if (category === 'issues' && new URL(call.url).search === issueDetailQuery && /^api\/3\/issue\/[a-zA-Z0-9_-]+$/.test(path)) return { category };
	if (category === 'comments' && /^api\/3\/issue\/[a-zA-Z0-9_-]+\/comment$/.test(path)) return { category };
	if (category === 'profiles' && path === 'api/3/user/search') return { category };
}

// Only cache ordinary Cloud responses. An unknown shape is still passed to the
// caller intact. Never infer visibility from the issue key or the name of a Space.
function ordinary(row: any) {
	return typeof row?.key === 'string' && !!row.key && typeof row.fields?.summary === 'string' &&
		ordinaryAccess(row.fields);
}

const account = (id: unknown): id is string =>
	typeof id === 'string' && id.length > 0 && id.length <= 128 && id !== 'unknown' && !/\s/.test(id);

function validShape(category: Category, data: any) {
	switch (category) {
		case 'issues': return ordinary(data);
		case 'lists': return Array.isArray(data?.issues) && data.issues.length <= 100 && data.issues.every(ordinary);
		case 'comments': return Array.isArray(data?.comments) && data.comments.length <= 100 &&
			data.comments.every((row: any) => typeof row?.id === 'string' && row.body != null && account(row.author?.accountId));
		case 'profiles': return Array.isArray(data) && data.length <= 100 &&
			data.every(row => account(row?.accountId) && typeof row.displayName === 'string');
	}
}

// Count structured identities, including nested authors and ADF mentions. Do not
// mine free text. Reject unknown identities and restricted or service comments.
function participants(data: any, directory: boolean, comments: boolean) {
	const ids = new Set<string>();
	const pending = [data];
	while (pending.length) {
		const row = pending.pop();
		if (!row || typeof row !== 'object') continue;
		if (!comments && row.comments != null && (!Array.isArray(row.comments) || row.comments.length)) return;
		if (row.jsdPublic != null || row.visibility != null || row.internal === true ||
			row.projectTypeKey === 'service_desk' || row.key === 'sd.public.comment') return;
		if ('accountId' in row) {
			if (!account(row.accountId) || row.accountType === 'app') return;
			ids.add(row.accountId);
			// Never rewrite arbitrary user-authored JSON in custom fields or ADF.
			if (!directory && typeof row.displayName === 'string' && (row.avatarUrls || row.accountType)) {
				delete row.emailAddress;
				delete row.timeZone;
				delete row.locale;
			} else if ('emailAddress' in row && !directory) return;
		} else if ('displayName' in row || 'emailAddress' in row) return;
		if (row.type === 'mention') {
			if (!isPersonMention(row) || !account(row.attrs?.id)) return;
			ids.add(row.attrs.id);
		}
		if (ids.size > 256) return;
		for (const item of Object.values(row)) if (item && typeof item === 'object') pending.push(item);
	}
	return [...ids];
}

export function projectContent(category: Category, raw: Uint8Array<ArrayBuffer>, enabled: Set<string>) {
	if (category === 'images') return { bytes: raw, subjects: [] as string[] };
	try {
		const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
		if (!validShape(category, data)) return;
		const subjects = participants(data, category === 'profiles', category !== 'lists' && enabled.has('comments'));
		if (!subjects) return;
		// Directory results never need account contact information or time zones.
		const result = category === 'profiles' ? data.map(({ accountId, displayName, accountType, active, avatarUrls }: any) =>
			({ accountId, displayName, accountType, active, avatarUrls: { '48x48': avatarUrls?.['48x48'] } })) : data;
		return { bytes: new TextEncoder().encode(JSON.stringify(result)), subjects };
	} catch { return; }
}
