import { issueDetailQuery } from '../shared/jira/issue-access.ts';
import { createHash } from 'node:crypto';
import { contentRead } from './jira-content.ts';
import { catalogKind } from './jira-catalog.ts';

export type ReadAuthority = {
	origin: string; client: string; site: string; account: string; session: string;
	until: number; version: number; active: () => boolean; sessionAlive?: () => boolean;
};
export type JiraCall = {
	request: Request; path: string; url: string; body?: ArrayBuffer; auth?: ReadAuthority;
};
export const searchPath = /^api\/[23]\/search(\/jql)?$/;

export const sessionHash = (id: string) => createHash('sha256').update(id).digest('hex') + ':';
const sharedRead = /^(api\/[23]\/(issue\/[a-zA-Z0-9_-]+|project\/search|filter\/search|field|issuetype|status|priority)|agile\/1\.0\/board)$/;
const json = /^application\/json(?:\s*;|$)/i;
export const maxBody = 512 * 1024;

// Conservative equality. Reordering repeated query parameters or normalizing JQL
// can change the request. Keep neither the URL nor the request body as a map key.
export function readKey(call: JiraCall, enabled = new Set<string>()) {
	const { request, path, url, body, auth } = call;
	const { headers, method } = request;
	if (!auth || headers.has('range')) return;
	const session = headers.get('X-Jiro-Session');
	const content = contentRead(call, enabled);
	// A browser <img> sends the same authenticated cookie but no custom header.
	if (session !== auth.session && !(session === null && content?.category === 'images')) return;
	if (method === 'GET') {
		if (!content && !sharedRead.test(path)) return;
	} else if (method !== 'POST' || !searchPath.test(path) || !body?.byteLength ||
		body.byteLength > 64 * 1024 || !json.test(headers.get('content-type') ?? '')) return;
	const kind = catalogKind(path, url, request);
	const prefix = sessionHash(auth.session);
	const context = [auth.origin, auth.client, auth.site, auth.account, auth.version, method,
		headers.get('accept'), headers.get('content-type'), kind];
	function digest(target: string, category?: string) {
		const hash = createHash('sha256').update(JSON.stringify([...context, target, category]));
		if (body) hash.update(new Uint8Array(body));
		return prefix + hash.digest('hex');
	}
	if (content?.category === 'comments') {
		const issue = url.split('?')[0].slice(0, -'/comment'.length) + issueDetailQuery;
		content.parent = digest(issue, 'issues');
	}
	return { key: digest(url, content?.category), kind, content };
}

// Read at most one bounded prefix on a second stream. On overflow the original
// branch (including that prefix) still streams to its caller without truncation.
const raster = /^image\/(?:png|jpeg|webp|gif|avif)(?:\s*;|$)/i;
export async function boundedBody(res: Response, image = false) {
	const type = res.headers.get('content-type');
	if (!res.body || !type || !(image ? raster : json).test(type) || res.headers.has('content-range') ||
		Number(res.headers.get('content-length')) > maxBody) return;
	return readBytes(res.clone().body!, maxBody);
}

export async function readBytes(stream: ReadableStream<Uint8Array>, limit: number) {
	const reader = stream.getReader();
	const chunks = [];
	let size = 0;
	try {
		for (;;) {
			const { value, done } = await reader.read();
			if (done) break;
			size += value.length;
			if (size > limit || chunks.length >= 1024) return;
			chunks.push(value);
		}
		const bytes = new Uint8Array(size);
		let offset = 0;
		for (const chunk of chunks) {
			bytes.set(chunk, offset);
			offset += chunk.length;
		}
		return bytes;
	} finally {
		// Waiting for one branch's cancellation can deadlock the other.
		void reader.cancel().catch(() => {});
	}
}
