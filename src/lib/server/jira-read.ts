import { createHash } from 'node:crypto';
import { catalogKind } from './jira-catalog.ts';

export type ReadAuthority = {
	origin: string; client: string; site: string; account: string; session: string;
	until: number; version: number; active: () => boolean;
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
export function readKey({ request, path, url, body, auth }: JiraCall) {
	const { headers, method } = request;
	if (!auth || headers.get('X-Jiro-Session') !== auth.session || headers.has('range')) return;
	if (method === 'GET') {
		if (!sharedRead.test(path)) return;
	} else if (method !== 'POST' || !searchPath.test(path) || !body?.byteLength ||
		body.byteLength > 64 * 1024 || !json.test(headers.get('content-type') ?? '')) return;
	const kind = catalogKind(path, url, request);
	const hash = createHash('sha256').update(JSON.stringify([
		auth.origin, auth.client, auth.site, auth.account, auth.version, method, url,
		headers.get('accept'), headers.get('content-type'), kind
	]));
	if (body) hash.update(new Uint8Array(body));
	return { key: sessionHash(auth.session) + hash.digest('hex'), kind };
}

// Read at most one bounded prefix on a second stream. On overflow the original
// branch (including that prefix) still streams to its caller without truncation.
export async function boundedJson(res: Response) {
	const type = res.headers.get('content-type');
	if (!res.body || !type || !json.test(type) || res.headers.has('content-range') ||
		Number(res.headers.get('content-length')) > maxBody) return;
	const reader = res.clone().body!.getReader();
	const chunks = [];
	let size = 0;
	try {
		for (;;) {
			const { value, done } = await reader.read();
			if (done) break;
			size += value.length;
			if (size > maxBody || chunks.length >= 1024) return;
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
