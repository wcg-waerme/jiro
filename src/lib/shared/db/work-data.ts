// Treat document text as authored content. Only inspect structured Jira references.
// Never reinterpret ids of attachments, cards, issue links or local editor nodes.
type JsonObject = Record<string, any>;
const object = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
const account = (v: JsonObject) => typeof v.accountId === 'string' && v.accountId.length > 0;
const mention = (v: JsonObject) => v.type === 'mention';
export const draftPrefix = (site: string, id: string) => 'jiro.drafts.' + JSON.stringify([site, id]) + '.';

// Tiptap carries additional ADF attributes inside attrs.adf. Preserve Jira's
// structural fields there. Unknown kinds must never be treated as users.
function mentionKind(node: JsonObject) {
	const attrs = node.attrs ?? {};
	const extra = attrs.adf?.attrs;
	const userType = attrs.userType ?? extra?.userType;
	const accessLevel = attrs.accessLevel ?? extra?.accessLevel;
	return {
		...(userType !== undefined && { userType: ['DEFAULT', 'SPECIAL', 'APP'].includes(userType) ? userType : 'UNKNOWN' }),
		...(accessLevel !== undefined && { accessLevel: ['NONE', 'SITE', 'APPLICATION', 'CONTAINER'].includes(accessLevel) ? accessLevel : 'UNKNOWN' })
	};
}

export function isPersonMention(node: JsonObject) {
	const { userType, accessLevel } = mentionKind(node);
	return typeof node.attrs?.id === 'string' && !!node.attrs.id.trim() &&
		(!userType || userType === 'DEFAULT') && accessLevel !== 'UNKNOWN';
}

function transform(value: unknown, names?: Map<string, string>): unknown {
	if (Array.isArray(value)) return value.map(item => transform(item, names));
	if (!object(value)) return value;
	if (mention(value)) {
		const id = typeof value.attrs?.id === 'string' ? value.attrs.id : undefined;
		const kind = mentionKind(value);
		const extra = value.attrs?.adf && Object.keys(kind).length ? { adf: { attrs: kind } } : kind;
		const name = names?.get(id ?? '');
		return { ...value, attrs: { id, ...extra, ...(name && { text: '@' + name }) } };
	}
	if ((value.type === 'adfBlock' || value.type === 'adfInline') && Array.isArray(value.attrs?.view?.files)) {
		// Issue attachments may carry an author even though the editor only needs File.
		const { attrs } = value;
		const files = attrs.view.files.map((file: unknown) => {
			if (!object(file)) return file;
			const { id, name, mime, mediaId } = file;
			return { id, name, mime, mediaId };
		});
		value = { ...value, attrs: { ...attrs, view: { ...attrs.view, files } } };
	}
	if (object(value) && account(value)) {
		// A user picker needs only the accountId. Other objects may carry additional authored fields.
		const { displayName, avatarUrls, avatarUrl, emailAddress, timeZone, locale, active, self, accountType,
			name, key, label, ...rest } = value;
		value = rest;
	}
	return Object.fromEntries(Object.entries(value as JsonObject).map(([k, v]) => [k, transform(v, names)]));
}

export function hasWorkReference(value: unknown, unlabeled = false): boolean {
	if (Array.isArray(value)) return value.some(item => hasWorkReference(item, unlabeled));
	if (!object(value)) return false;
	if (mention(value)) return !unlabeled || !value.attrs?.text || value.attrs.text === '@';
	if (account(value)) return !unlabeled;
	return Object.values(value).some(item => hasWorkReference(item, unlabeled));
}

export function workJson(value: unknown) {
	return JSON.stringify(transform(value));
}

export function minimizeDrafts(site: string, id: string) {
	const prefix = draftPrefix(site, id);
	for (const key of Object.keys(localStorage)) {
		if (!key.startsWith(prefix)) continue;
		const before = localStorage.getItem(key);
		if (!before) continue;
		let draft;
		try { draft = JSON.parse(before); } catch { continue; } // Leave unreadable work for its owner.
		if (draft?.type !== 'doc') continue;
		const next = workJson(draft);
		if (next !== before && localStorage.getItem(key) === before) localStorage.setItem(key, next);
	}
}

export class UnresolvedPerson extends Error {
	constructor() { super('A person could not be verified in Jira. Review the reference before sending.'); }
}

// At use time ask Jira as the current user, using only distinct structured ids.
// No profile directory, draft content or inferred identities go to the server.
export async function resolveWork<T>(body: T, lookup: (id: string) => Promise<unknown>): Promise<T> {
	const ids = new Set<string>();
	function visit(value: unknown) {
		if (Array.isArray(value)) return value.forEach(visit);
		if (!object(value)) return;
		if (mention(value)) {
			if (!isPersonMention(value)) throw new UnresolvedPerson();
			ids.add(value.attrs.id);
		} else if (account(value)) ids.add(value.accountId);
		else Object.values(value).forEach(visit);
	}
	visit(body);
	if (!ids.size) return body;
	const names = new Map<string, string>();
	for (const id of ids) {
		const result = await lookup(id);
		if (!object(result) || result.accountId !== id || result.active !== true ||
			typeof result.displayName !== 'string' || !result.displayName.trim()) throw new UnresolvedPerson();
		names.set(id, result.displayName);
	}
	return transform(body, names) as T;
}
