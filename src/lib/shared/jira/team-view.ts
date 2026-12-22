import type { View } from './api.ts';
import type { ViewDefaults } from './view-defaults.ts';

export const symbols = ['People', 'Target', 'Flag', 'Calendar', 'Inbox', 'Rocket'] as const;
export type SymbolName = typeof symbols[number];
export type TeamView = View & { symbol?: SymbolName; defaults?: ViewDefaults; revision: string; owner: boolean; favourite: boolean };

export type SharePermission = {
	id?: number | string;
	type: string;
	project?: { id?: string; key?: string; name?: string };
	role?: { id?: number | string; name?: string };
	group?: { groupId?: string; name?: string };
	user?: { displayName?: string; accountId?: string };
};

export type FilterSharing = { sharePermissions?: SharePermission[]; editPermissions?: SharePermission[] };

export function sharingScope({ sharePermissions, editPermissions }: FilterSharing) {
	if (!Array.isArray(sharePermissions) || (editPermissions != null && !Array.isArray(editPermissions))) return;
	const permissions = editPermissions ? [...sharePermissions, ...editPermissions] : sharePermissions;
	if (!permissions.length) return 'Private';
	if (permissions.some((p) => p?.type === 'global')) return 'Public';
	if (permissions.some((p) => ['loggedin', 'authenticated'].includes(p?.type))) return 'Everyone signed in';
	if (permissions.every((p) => ['project', 'projectRole', 'group', 'user'].includes(p?.type))) return 'Shared';
}
