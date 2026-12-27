import { goto } from '$app/navigation';
import { page } from '$app/state';
import { planningField, planningResource } from '#lib/shared/jira/planning.ts';
import type { PlanningItem, PlanningKind } from '#lib/shared/jira/planning-directory.ts';

// Keep the resource in a fragment, outside the HTTP request. Only the server
// responses supply labels or prove access, including on Back and on reload.
export function openPlanning(item: PlanningItem | PlanningKind, fromGoal?: string) {
	const target = typeof item === 'string' ? undefined : item;
	const directory = typeof item === 'string' ? item : item.kind;
	const depth = page.state.menuDepth;
	return goto('/' + directory + 's' + (target ? '#' + encodeURIComponent(target.id) : ''), {
		reset: false, persistState: true,
		state: {
			inApp: true, menuDepth: depth === undefined ? undefined : depth + 1,
			planningKey: target?.key, planningField: target?.field, planningFrom: fromGoal
		}
	});
}

export function planningTarget(kind: PlanningKind, hash: string, state: App.PageState): PlanningItem | undefined {
	if (!hash || hash.length > 1024) return;
	let id: string;
	try { id = decodeURIComponent(hash.slice(1)); } catch { return; }
	if (planningResource.exec(id)?.[2] !== kind) return;
	const field = state.planningField;
	const key = state.planningKey;
	return {
		kind, id, label: '', field: field && planningField.test(field) ? field : undefined,
		key: typeof key === 'string' ? key : undefined
	};
}
