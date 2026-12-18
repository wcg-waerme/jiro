import type { Cat, User } from '#lib/shared/jira/api.ts';
import type { Criteria } from '#lib/modules/views/model/index.ts';

export type Field = keyof Criteria;
export type SearchField = { id: string; key: Field; label: string };
export type Look = {
	id: string;
	field?: string;
	icon?: string;
	team?: boolean;
	project?: { name: string; avatar?: string };
	cat?: Cat;
	user?: User | null;
	label?: string;
};
export type Option = { id: string; label: string; value: Look };
export type Suggestions = { options: Option[]; onquery?: (query: string) => void; people?: boolean };

export const option = (id: string, label: string, look: Omit<Look, 'id'> = {}): Option => ({ id, label, value: { id, ...look } });

// Jira's catalog and the cached issues overlap. Prefer the first name and keep any icon found later.
export function uniq(items: Option[]) {
	const by = new Map<string, Option>();
	for (const item of items) {
		const previous = by.get(item.id);
		if (!previous) by.set(item.id, item);
		else if (!previous.value.icon && item.value.icon) by.set(item.id, { ...previous, value: { ...previous.value, icon: item.value.icon } });
	}
	return [...by.values()];
}
