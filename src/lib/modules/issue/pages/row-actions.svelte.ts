import { rowFor } from './row-selection.svelte.ts';
import { untrack } from 'svelte';
import { type Prop } from '#lib/modules/issue/components/prop-picker/index.ts';
import { type Issue, type Sprint } from '#lib/shared/jira/api.ts';
import { each, issues, open, toSprint } from '#lib/modules/issue/model/index.ts';
import { me } from '#lib/modules/session/model/index.ts';
import { type Box } from '#lib/shared/helpers/ui.ts';
import type { IssueView } from './issue-view.svelte.ts';
import type { RowSelection } from './row-selection.svelte.ts';

export function rowActions(data: IssueView, rows: RowSelection, closeViewMenus: () => void,
	say: (text: string, ok: boolean) => void, report: (e: unknown) => void) {
	const { key, ordered, selectionScope, boardSprints } = $derived(data);
	const marked = $derived(rows.marked);
	let picker = $state<{ anchor: Box; owner: Element; issue: Issue } | null>(null);

	// a Scrum board's sprints: started, completed (its open issues to the backlog or a sprint to come), made
	const canMoveSprint = $derived(data.planning && !!boardSprints.length);
	let moving = $state<{ anchor: Box; owner: Element; keys: string[] } | null>(null);
	function pickSprint(el: Element, keys: string[], anchor: Box = el.getBoundingClientRect()) {
		if (canMoveSprint) moving = { anchor, owner: el, keys };
	}
	function moveSprint(keys: string[], to: Sprint | null) {
		each(keys, (k) => toSprint(k, to)).then((failed) => failed && report(new Error(failed)), report);
	}
	/** Opens the transitions for `issue` under `el`; they arrive with the issue, so a row's first click fetches it. */
	function pickStatus(el: Element, issue: Issue, anchor?: Box) {
		if (!anchor && picker?.owner === el) return void (picker = null);
		picker = { anchor: anchor ?? el.getBoundingClientRect(), owner: el, issue };
		if (!issue.transitions) open(issue.key);
	}
	/** S: the status picker of the target, under its status button or row. */
	function statusOf(issue: Issue) {
		const el = document.querySelector('[data-status-button]') ?? document.querySelector(`[data-key="${CSS.escape(issue.key)}"] [data-status]`) ?? rowFor(issue.key) ?? document.querySelector('main h1');
		if (el) pickStatus(el, issue);
	}
	const link = (k: string) => `${me.get()?.site}/browse/${k}`;
	function copyLink(k: string) {
		copy(link(k));
	}
	const copy = (text: string) => navigator.clipboard.writeText(text).then(() => say(`Copied ${text}`, true), report);

	// right click on a row or card: its actions at the pointer (Shift keeps the browser's own menu)
	let menu = $state<{ anchor: Box; owner: Element; issue: Issue } | null>(null);

	// a row's property clicked (or A/P/L on the highlighted row): its picker; a marked row's changes every marked one
	let rowProp = $state<{ what: Prop; keys: string[]; anchor: Box; owner: Element } | null>(null);
	const targetsOf = (k: string) => marked.includes(k) ? marked : [k];
	function showProp(el: Element, keys: string[], what: Prop, anchor: Box = el.getBoundingClientRect()) {
		if (rowProp?.owner === el) return void (rowProp = null);
		rowProp = { what, keys, anchor, owner: el };
	}
	function pickProp(el: Element, issue: Issue, what: Prop) {
		showProp(el, targetsOf(issue.key), what);
	}
	function pickRowStatus(el: Element, issue: Issue) {
		if (marked.includes(issue.key)) pickProp(el, issue, 'status');
		else pickStatus(el, issue);
	}
	function bulkProp(what: Prop) {
		const el = document.querySelector<HTMLElement>(`[data-bulk="${what}"]`);
		if (el && marked.length) showProp(el, marked, what);
	}
	/** The menu of the row or card at `target`, at a point; false where there is none. */
	function menuAt(target: EventTarget | null, x: number, y: number) {
		const el = (target as Element).closest<HTMLElement>('[data-key]');
		const issue = el && issues.get()[el.dataset.key!];
		if (!issue) return false;
		picker = null;
		closeViewMenus();
		rows.select(issue.key);
		menu = { anchor: { left: x, top: y, right: x, bottom: y }, owner: el, issue };
		return true;
	}

	function reset() {
		rowProp = moving = menu = picker = null;
	}
	$effect(() => {
		void selectionScope;
		rows.reset();
		reset();
	});
	function retain(keep: (k: string) => boolean) {
		// Multi-pickers can stay open across edits. Never let a second edit reach a row filtered out by the first.
		if (rowProp && !rowProp.keys.every(keep)) rowProp = null;
		if (moving && !moving.keys.every(keep)) moving = null;
		if (menu && !keep(menu.issue.key)) menu = null;
		if (!key && picker && !keep(picker.issue.key)) picker = null;
		rows.retain(keep);
	}
	$effect(() => {
		const available = new Set(ordered.map((i) => i.key));
		untrack(() => retain((k) => available.has(k)));
	});
	function folded(items: Issue[]) {
		const hidden = new Set(items.map((i) => i.key));
		retain((k) => !hidden.has(k));
	}

	return {
		pickStatus, pickRowStatus, pickProp, showProp, bulkProp, statusOf, menuAt, targetsOf,
		pickSprint, moveSprint, copy, copyLink, link, reset, folded,
		get blocking() { return !!(menu || rowProp || picker); },
		get canMoveSprint() { return canMoveSprint; },
		get moving() { return moving; },
		get menu() { return menu; },
		get rowProp() { return rowProp; },
		get picker() { return picker; },
		closeMenu() { menu = null; },
		closeProp() { rowProp = null; },
		closeStatus() { picker = null; },
		closeSprint() { moving = null; }
	};
}

export type RowActions = ReturnType<typeof rowActions>;
