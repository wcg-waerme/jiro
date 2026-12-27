import type { Issue } from './api.ts';

export type Asset = {
	id: string;
	workspaceId: string;
	key: string;
	label: string;
	type: string;
	schemaId: string;
	created?: string;
	updated?: string;
};

export type AssetsPage = { items: Asset[]; next?: number };
export type AssetIssues = { issues: { key: string; summary: string }[]; partial?: true };
export type AssetRef = { id: string; workspaceId: string };
export type AssetDirection = 'inbound' | 'outbound';
export type AssetRequest =
	| { id: string; workspaceId?: string }
	| { browse: true; startAt: number }
	| { query: string; startAt: number }
	| { anchor: string; workspaceId: string; direction: AssetDirection; startAt: number };
export const assetWorkspace = /^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
export const assetId = (v: unknown): v is string => typeof v === 'string' && /^[1-9]\d{0,18}$/.test(v);
export const assetFieldType = 'com.atlassian.jira.plugins.cmdb:cmdb-object-cftype';

export function assetRef(value: unknown): AssetRef | undefined {
	if (!value || typeof value !== 'object') return;
	const { id, workspaceId, objectId } = value as Record<string, unknown>;
	if (typeof workspaceId === 'string' && assetWorkspace.test(workspaceId) && assetId(objectId) &&
		id === workspaceId + ':' + objectId) return { id: objectId, workspaceId };
}

// Keep references only on the current live issue. A cached or cloned issue
// has no authority to open a linked object from a previous login.
type Context = { links: AssetRef[]; fields: string[]; current: () => boolean };
type Raw = { fields: Record<string, unknown>; schema?: Record<string, { custom?: string }> };
const references = new WeakMap<NonNullable<Issue['props']>, Context>();

export function attachAssets(issue: Issue, raw: Raw, current: () => boolean) {
	const unique = new Map<string, AssetRef>();
	const fields: string[] = [];
	for (const [field, values] of Object.entries(raw.fields)) {
		if (!/^customfield_\d+$/.test(field)) continue;
		const type = raw.schema?.[field]?.custom;
		if (type && type !== assetFieldType) continue;
		if (type) fields.push(field);
		if (!Array.isArray(values)) continue;
		for (const value of values) {
			const ref = assetRef(value);
			if (ref) unique.set(ref.workspaceId + ':' + ref.id, ref);
		}
	}
	if (unique.size || fields.length) references.set(issue.props ??= {}, { links: [...unique.values()], fields, current });
	else if (issue.props) references.delete(issue.props);
}

export function objectFieldIds(issue: Issue): string[] {
	const context = issue.props && references.get(issue.props);
	return context?.current() ? [...context.fields] : [];
}

export function assetsOf(issue: Issue) {
	const context = issue.props && references.get(issue.props);
	return context?.current() ? context.links : [];
}
