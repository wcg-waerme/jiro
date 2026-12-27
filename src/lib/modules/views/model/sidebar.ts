import type { Issue, View } from '#lib/shared/jira/api.ts';
import type { Sort } from '#lib/shared/jira/sidebar-preferences.ts';

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const byName = (a: View, b: View) => collator.compare(a.name, b.name) || a.id.localeCompare(b.id);

/** The most recent issue change we know about, never the time a list was refreshed.
 * Spaces can have issues from multiple views without ever loading their own list. */
export function lastChanges(issues: Record<string, Issue>, lists: Record<string, { keys: string[] }>) {
	const changes = new Map<string, number>();
	for (const issue of Object.values(issues)) {
		const at = Date.parse(issue.updated);
		if (!Number.isFinite(at)) continue;
		changes.set('i-' + issue.key, at);
		const space = 'p-' + issue.project.key;
		changes.set(space, Math.max(at, changes.get(space) ?? 0));
	}
	for (const [id, list] of Object.entries(lists)) {
		if (id.startsWith('p-') || id.endsWith('~rules')) continue;
		let latest = 0;
		for (const key of list.keys) latest = Math.max(latest, changes.get('i-' + key) ?? 0);
		if (latest) changes.set(id, latest);
	}
	return changes;
}

export function byActivity(sort: Sort, recent: string[], changes: Map<string, number>, manual: string[] = []) {
	const order = sort === 'used' ? recent : sort === 'personal' ? manual : [];
	const score = sort === 'changed' ? changes : new Map(order.map((id, i) => [id, order.length - i]));
	const rank = (id: string) => score.get(id) ?? 0;
	const latest = (ids: string[]) => ids.reduce((max, id) => Math.max(max, rank(id.replace(/^~/, ''))), 0);
	return {
		view: (a: View, b: View) => rank(b.id) - rank(a.id) || byName(a, b),
		folder: (a: { name: string; ids: string[] }, b: { name: string; ids: string[] }) =>
			latest(b.ids) - latest(a.ids) || collator.compare(a.name, b.name)
	};
}

/** Replay a single relative move on the latest personal order. Missing and hidden destinations
 * keep their slots. The first move from an automatic sort starts with the order on screen. */
export function movedOrder(saved: string[], personal: boolean, visible: readonly string[], from: number, to: number) {
	const pending = new Set(visible);
	const ordered = personal ? saved.filter((id) => pending.delete(id)) : [];
	ordered.push(...pending);
	const source = visible[from];
	ordered.splice(ordered.indexOf(source), 1);
	ordered.splice(ordered.indexOf(visible[to]) + (to > from ? 1 : 0), 0, source);
	const onScreen = new Set(visible);
	let i = 0;
	const merged = saved.map((id) => onScreen.has(id) ? ordered[i++] : id);
	return merged.concat(ordered.slice(i));
}
