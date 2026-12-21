import type { Issue, View } from '#lib/shared/jira/api.ts';
import type { Sort } from './personal-settings.model.ts';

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

export function byActivity(sort: Sort, recent: string[], changes: Map<string, number>) {
	const score = sort === 'changed' ? changes : sort === 'used' ?
		new Map(recent.map((id, i) => [id, recent.length - i])) : new Map<string, number>();
	const rank = (id: string) => score.get(id) ?? 0;
	const latest = (ids: string[]) => ids.reduce((max, id) => Math.max(max, rank(id.replace(/^~/, ''))), 0);
	return {
		view: (a: View, b: View) => rank(b.id) - rank(a.id) || byName(a, b),
		folder: (a: { name: string; ids: string[] }, b: { name: string; ids: string[] }) =>
			latest(b.ids) - latest(a.ids) || collator.compare(a.name, b.name)
	};
}
