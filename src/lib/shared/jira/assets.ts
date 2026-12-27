import type { Issue } from './api.ts';

export type Asset = {
	id: string;
	key: string;
	label: string;
	type: string;
	schemaId: string;
	created?: string;
	updated?: string;
};

export type AssetsPage = { items: Asset[]; next?: number };
export type AssetRef = { id: string; workspaceId: string };
export const assetWorkspace = /^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
export const assetId = (v: unknown): v is string => typeof v === 'string' && /^[1-9]\d{0,18}$/.test(v);

// Keep references only on the current live issue. A cached or cloned issue
// has no authority to open a linked object from a previous login.
type Context = { links: AssetRef[]; current: () => boolean };
type Raw = { fields: Record<string, unknown>; schema?: Record<string, { custom?: string }> };
const references = new WeakMap<NonNullable<Issue['props']>, Context>();

export function attachAssets(issue: Issue, raw: Raw, current: () => boolean) {
	const unique = new Map<string, AssetRef>();
	for (const [field, values] of Object.entries(raw.fields)) {
		if (!/^customfield_\d+$/.test(field) || !Array.isArray(values)) continue;
		const type = raw.schema?.[field]?.custom;
		if (type && type !== 'com.atlassian.jira.plugins.cmdb:cmdb-object-cftype') continue;
		for (const value of values) {
			const { id, workspaceId, objectId } = value ?? {};
			if (typeof workspaceId !== 'string' || !assetWorkspace.test(workspaceId) || !assetId(objectId) ||
				id !== workspaceId + ':' + objectId) continue;
			unique.set(id, { id: objectId, workspaceId });
		}
	}
	if (unique.size) references.set(issue.props ??= {}, { links: [...unique.values()], current });
}

export function assetsOf(issue: Issue) {
	const context = issue.props && references.get(issue.props);
	return context?.current() ? context.links : [];
}
