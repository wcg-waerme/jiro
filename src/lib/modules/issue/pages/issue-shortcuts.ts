import type { Issue } from '#lib/shared/jira/api.ts';
import type { Mode } from '#lib/modules/views/model/index.ts';
import type { Prop } from '#lib/modules/issue/components/prop-picker/index.ts';
import { rowFor, focusRow, type RowSelection } from './row-selection.svelte.ts';

type Shortcuts = {
	key: string | null;
	target?: Issue;
	inbox: boolean;
	menuPage: boolean;
	phoneRail: boolean;
	palette: boolean;
	displayMenu: boolean;
	openPalette(): void;
	closeDisplay(): void;
	help(): void;
	create(): void;
	find(): void;
	takeBack(): void;
	back(): void;
	setMode(mode: Mode): void;
	copyLink(key: string): void;
	menuAt(el: Element, x: number, y: number): void;
	editProp(id: string): void;
	bulkProp(what: Prop): void;
	pickProp(el: Element, issue: Issue, what: Prop): void;
	statusOf(issue: Issue): void;
	watch(issue: Issue): void;
	openJira(key: string): void;
	openIssue(key: string, replace?: boolean): void;
	step(by: number, from: string | null): string | undefined;
};

export function issueShortcuts(rows: RowSelection, ctx: Shortcuts) {
	let gAt = 0;
	/**
	 * Linear's keys. ⌘K the palette, ⌘. copies the issue's link. In the list J/K (↓/↑) move the highlight, Enter opens,
	 * Space looks; on an open issue J/K go to the next and previous, Esc back. S status, A assignee, P priority, L labels
	 * (on the issue in front), T log time, W watch, O Jira, C a new issue, G L / G B / G I / G T list, board, insights or timeline, 1–4 too, / the search,
	 * X marks the row for a change to several, ? the keys.
	 */
	return function keydown(e: KeyboardEvent) {
		const { key, inbox, menuPage, palette, displayMenu, target, phoneRail } = ctx;
		const { peek, marked, highlighted, mark, clearSelection, lead } = rows;
		if (e.defaultPrevented || e.isComposing || !(e.target instanceof HTMLElement)) return;
		const t = e.target;
		const typing = t.matches('input, textarea, select') || t.isContentEditable;
		if ((e.metaKey || e.ctrlKey) && e.key === 'k' && !palette) {
			e.preventDefault();
			ctx.openPalette();
			return;
		}
		if ((e.metaKey || e.ctrlKey) && e.key === '.' && target && !inbox && !menuPage && !typing) {
			e.preventDefault();
			ctx.copyLink(target.key);
			return;
		}
		// ⌘Z in a field is the field's own; elsewhere it takes the last change to an issue back
		if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && !typing && !document.querySelector('[role=dialog]:not(dialog), dialog[open]')) {
			e.preventDefault();
			ctx.takeBack();
			return;
		}
		if (e.key === 'Escape' && displayMenu) return ctx.closeDisplay();
		if (e.metaKey || e.ctrlKey || e.altKey || typing || document.querySelector('[role=dialog]:not(dialog), dialog[open]')) return;
		const k = e.key.toLowerCase();
		if (inbox || menuPage) {
			if (k === 'escape' && inbox) ctx.back();
			else if (k === 'c') ctx.create();
			else if (k === '/' && menuPage) { e.preventDefault(); ctx.openPalette(); }
			return;
		}
		if (Date.now() - gAt < 1000 && (k === 'l' || k === 'b' || k === 'i' || k === 't')) {
			gAt = 0;
			ctx.setMode(k === 'l' ? 'list' : k === 'b' ? 'board' : k === 'i' ? 'insights' : 'timeline');
		} else if (k === 'g') gAt = Date.now();
		else if (e.key >= '1' && e.key <= '4') ctx.setMode((['list', 'board', 'insights', 'timeline'] as const)[+e.key - 1]);
		else if (e.key === '/') {
			e.preventDefault();
			ctx.find();
		} else if (e.key === '?') ctx.help();
		else if (k === 'x' && !key && highlighted) {
			e.preventDefault();
			if (!e.repeat) mark(highlighted, e.shiftKey);
		} else if (!key && !peek && marked.length && (k === 's' || k === 'a' || k === 'p' || k === 'l')) {
			e.preventDefault();
			ctx.bulkProp(k === 's' ? 'status' : k === 'a' ? 'assignee' : k === 'p' ? 'priority' : 'labels');
		} else if ((e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) && !key && highlighted) {
			const el = rowFor(highlighted);
			if (el) {
				e.preventDefault();
				const { left, bottom } = el.getBoundingClientRect();
				ctx.menuAt(el, left, bottom);
			}
		} else if (k === 't' && (key || peek)) {
			e.preventDefault();
			ctx.editProp('time');
		} else if (k === 'w' && (key || peek) && target?.watching !== undefined) ctx.watch(target);
		else if (e.key === 'Escape') {
			if (marked.length && !key) clearSelection();
			else if (key) ctx.back();
			else if (peek) rows.peek = null;
			else if (!phoneRail && highlighted) clearSelection();
			else if (phoneRail) ctx.back();
		} else if (k === 's' && target) {
			e.preventDefault();
			ctx.statusOf(target);
		} else if (k === 'o' && target) ctx.openJira(target.key);
		else if (k === 'c') {
			e.preventDefault();
			ctx.create();
		} else if ((k === 'a' || k === 'p' || k === 'l') && (key || peek)) {
			e.preventDefault();
			ctx.editProp(k === 'a' ? 'assignee' : k === 'p' ? 'priority' : 'labels');
		} else if ((k === 'a' || k === 'p' || k === 'l') && highlighted && target) {
			// the highlighted row: under its value, or the row where it doesn't show one
			e.preventDefault();
			const what: Prop = k === 'a' ? 'assignee' : k === 'p' ? 'priority' : 'labels';
			const row = rowFor(highlighted);
			const el = row?.querySelector(`[data-prop="${what}"]`) ?? row;
			if (el) ctx.pickProp(el, target, what);
		} else if ((e.key === 'Enter' || e.key === ' ') && !key && highlighted) {
			// On other buttons Enter and Space still activate that control.
			if (t.closest('button, a') && !t.closest('[data-key]')) return;
			e.preventDefault();
			const k = highlighted;
			lead(k);
			if (e.key === 'Enter') ctx.openIssue(k);
			else rows.peek = peek ? null : k;
		} else if (k === 'j' || k === 'k' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
			e.preventDefault();
			const next = ctx.step(k === 'j' || e.key === 'ArrowDown' ? 1 : -1, key ?? highlighted);
			if (!next) return;
			lead(next);
			if (key) ctx.openIssue(next, true);
			else {
				if (peek) rows.peek = next;
				focusRow(next);
			}
		}
	};
}
