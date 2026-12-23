import { fieldHints, fieldIds } from '../shared/jira/field-roles.ts';

// Only the field discovery call and the three search pickers opt into this smaller wire format.
const paths = /^api\/2\/(field|issuetype|status|priority)$/;
export function catalogKind(path: string, url: string, request: Request) {
	if (request.method !== 'GET' || request.headers.get('X-Jiro-Catalog') !== '1' || url.includes('?')) return;
	return paths.exec(path)?.[1];
}

const label = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 255;

// Project the fields the picker reads. Never spread a provider object into a retained entry.
export function projectCatalog(kind: string, bytes: Uint8Array) {
	try {
		const rows = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
		if (!Array.isArray(rows) || !rows.length) return;
		if (kind === 'field') {
			if (!rows.every(row => label(row?.id) && label(row?.name))) return;
			const hints = fieldHints(rows);
			if (!fieldIds(Object.values(hints))) return;
			return new TextEncoder().encode(JSON.stringify({ fieldHints: hints }));
		}
		const values = [];
		for (const { id, name, statusCategory, iconUrl } of rows) {
			if (!label(name)) return;
			if (kind === 'status') {
				const key = statusCategory?.key;
				if (typeof id !== 'string' || !/^\d+$/.test(id) || !label(key)) return;
				values.push({ id, name, statusCategory: { key } });
			} else {
				if (iconUrl != null && (typeof iconUrl !== 'string' || iconUrl.length > 1024 ||
					!/^https:\/\/[a-z0-9.-]+\/[^?#]*$/i.test(iconUrl))) return;
				values.push({ name, iconUrl });
			}
		}
		return new TextEncoder().encode(JSON.stringify(values));
	} catch {
		// Unexpected Jira shapes pass through to the existing client.
		return;
	}
}

// A local ceiling can only shorten an origin lifetime. Reject ambiguous directives.
export function lifetime(headers: Headers, ceiling: number, now: number): number {
	if (headers.has('set-cookie') || headers.has('content-range') || headers.has('pragma')) return 0;
	const vary = headers.get('vary');
	if (vary && vary.split(',').some(v => !['accept', 'accept-encoding', 'authorization'].includes(v.trim().toLowerCase()))) return 0;
	const age = headers.get('age') ?? '0';
	if (!/^\d+$/.test(age)) return 0;
	const issued = headers.has('date') ? Date.parse(headers.get('date')!) : now;
	if (!Number.isFinite(issued)) return 0;
	let limit = ceiling;
	let seen = false;
	for (const value of (headers.get('cache-control') ?? '').toLowerCase().split(',')) {
		const directive = value.trim();
		if (['', 'public', 'private', 'must-revalidate', 'no-transform'].includes(directive)) continue;
		const max = /^max-age=(\d+)$/.exec(directive);
		if (!max || seen) return 0;
		seen = true;
		limit = Math.min(limit, Number(max[1]) * 1000);
	}
	if (headers.has('expires')) limit = Math.min(limit, Date.parse(headers.get('expires')!) - issued);
	return limit - Math.max(now - issued, Number(age) * 1000);
}

// A list of issue types or workflow states can disclose a Space. Require a live
// conditional request for each reuse, even if the previous response was fresh.
export function catalogValidator(kind: string, headers: Headers) {
	if (kind === 'field' || kind === 'priority') return '';
	return entityTag(headers);
}

export function entityTag(headers: Headers) {
	const etag = headers.get('etag');
	return etag && /^(?:W\/)?"[\x21\x23-\x7e]{1,200}"$/.test(etag) ? etag : null;
}
