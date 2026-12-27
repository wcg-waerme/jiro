import { assetFieldType, assetId, assetRef, assetWorkspace, type AssetRef } from '#lib/shared/jira/assets.ts';

type Metadata = {
	name?: string;
	required?: boolean;
	operations?: string[];
	schema?: { custom?: string };
	allowedValues?: unknown;
};
export type ObjectIssue = {
	key?: string;
	id?: string;
	fields?: Record<string, unknown>;
	editmeta?: { fields?: Record<string, Metadata> };
};
export type ObjectField = {
	issueId: string;
	id: string;
	name: string;
	required: boolean;
	links: AssetRef[];
	allowed?: Set<string>;
};

export const objectKey = (object: AssetRef) => object.workspaceId + ':' + object.id;

// A set replaces the entire value. If even one reference is unknown, the
// existing field can still be displayed but must never become a write source.
function references(values: unknown): AssetRef[] | undefined {
	if (values === null) return [];
	if (!Array.isArray(values)) return;
	const links: AssetRef[] = [];
	const seen = new Set<string>();
	for (const item of values) {
		const ref = assetRef(item);
		if (!ref || seen.has(objectKey(ref)) || (links.length && links[0].workspaceId !== ref.workspaceId)) return;
		seen.add(objectKey(ref));
		links.push(ref);
	}
	return links;
}

export function editableObjects(issue: ObjectIssue, fieldIds: string[]): ObjectField[] {
	const issueId = issue?.id;
	if (!assetId(issueId)) return [];
	return fieldIds.flatMap(id => {
		const meta = issue.editmeta?.fields?.[id];
		if (!/^customfield_[1-9]\d*$/.test(id) || meta?.schema?.custom !== assetFieldType ||
			!Array.isArray(meta.operations) || !meta.operations.includes('set')) return [];
		const links = references(issue.fields?.[id]);
		if (!links) return [];
		const field: ObjectField = {
			issueId, id, links, required: meta.required !== false,
			name: typeof meta.name === 'string' && meta.name.trim() ? meta.name.trim() : id
		};
		if (meta.allowedValues != null) {
			const choices = references(meta.allowedValues);
			if (!choices) return [];
			field.allowed = new Set(choices.map(objectKey));
		}
		return [field];
	});
}

export function accepts(field: ObjectField, candidate: AssetRef) {
	return assetId(candidate.id) && typeof candidate.workspaceId === 'string' && assetWorkspace.test(candidate.workspaceId) &&
		(!field.links.length || field.links[0].workspaceId === candidate.workspaceId) &&
		(!field.allowed || field.allowed.has(objectKey(candidate)));
}

function sameLinks(actual: AssetRef[] | undefined, expected: AssetRef[]) {
	if (!actual || actual.length !== expected.length) return false;
	const keys = new Set(actual.map(objectKey));
	return expected.every(item => keys.has(objectKey(item)));
}

export function objectEdit(seen: ObjectField, current: ObjectField | undefined, additions: AssetRef[], removals: string[]) {
	if (!current || seen.issueId !== current.issueId || seen.id !== current.id || seen.name !== current.name ||
		seen.required !== current.required || !sameLinks(current.links, seen.links)) return;
	const keep = current.links.filter(link => !removals.includes(objectKey(link)));
	if (keep.length + removals.length !== current.links.length || !additions.every(item => accepts(current, item))) return;
	const expected = [...keep, ...additions];
	if (!expected.length && current.required) return;
	const set = expected.map(item => ({ workspaceId: item.workspaceId, id: objectKey(item), objectId: item.id }));
	if (!references(set) || sameLinks(current.links, expected)) return;
	return { body: { update: { [current.id]: [{ set }] } }, expected };
}

// A successful HTTP status alone does not establish that Jira linked the object.
export function confirmedObjects(issue: ObjectIssue, field: ObjectField, expected: AssetRef[]) {
	return issue?.id === field.issueId && sameLinks(references(issue.fields?.[field.id]), expected);
}
