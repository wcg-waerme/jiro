import { onDestroy } from 'svelte';
import type { OrderedSection } from '#lib/shared/jira/sidebar-preferences.ts';
import type { View } from '#lib/shared/jira/api.ts';
import type { Box } from '#lib/shared/helpers/ui.ts';

// null is a folder heading, '' is a loose pin, undefined is outside Favorites.
export type Target = { name: string; view?: View; group?: string | null; section?: OrderedSection };
export type Menu = Target & { anchor: Box; owner: HTMLElement };
export const keyOf = (t: Target) => t.view?.id ?? t.name;

export function sidebarGestures(
	show: (menu: Menu) => void,
	peers: (target: Target) => readonly string[],
	moveTo: (target: Target, index: number) => void,
) {
	function openMenu(target: Target, e: MouseEvent) {
		e.preventDefault();
		if (drag) return;
		if (hold) held = true;
		cancel();
		const owner = e.currentTarget as HTMLElement;
		const anchor = e.type === 'contextmenu' && (e.clientX || e.clientY)
			? { left: e.clientX, top: e.clientY, right: e.clientX, bottom: e.clientY }
			: owner.getBoundingClientRect();
		show({ ...target, owner, anchor });
	}
	// iOS does not send contextmenu for a button. Allow small movements without treating a scroll as a hold.
	let hold: { x: number; y: number; timer: ReturnType<typeof setTimeout> } | undefined;
	let held = false;
	function cancel() {
		clearTimeout(hold?.timer);
		hold = undefined;
	}
	onDestroy(cancel);
	function start(target: Target, e: PointerEvent) {
		cancel();
		if (e.pointerType === 'mouse' || !e.isPrimary || (e.target as Element).closest('[data-action]')) return;
		const owner = e.currentTarget as HTMLElement;
		const timer = setTimeout(() => {
			held = true;
			show({ ...target, owner, anchor: owner.getBoundingClientRect() });
		}, 450);
		hold = { x: e.clientX, y: e.clientY, timer };
	}
	function move(e: PointerEvent) {
		if (hold && Math.hypot(e.clientX - hold.x, e.clientY - hold.y) > 10) cancel();
	}

	// Only the handle takes over scrolling. The rest of the row still scrolls, opens on tap and has a hold menu.
	let drag = $state<{ id: number; target: Target; y: number; over?: string } | null>(null);
	function grab(target: Target, e: PointerEvent) {
		if (e.button || !e.isPrimary) return;
		e.stopPropagation();
		(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
		drag = { id: e.pointerId, target, y: e.clientY };
	}
	function dragOver(e: PointerEvent) {
		if (!drag || e.pointerId !== drag.id || (!held && Math.abs(e.clientY - drag.y) < 5)) return;
		held = true;
		const row = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-rank]');
		const match = drag.target.section ? row?.dataset.section === drag.target.section :
			!row?.dataset.section && (row?.dataset.group ?? null) === drag.target.group;
		drag.over = match ? row?.dataset.rank : undefined;
	}
	function drop(e: PointerEvent) {
		if (!drag || e.pointerId !== drag.id) return;
		dragOver(e);
		if (drag.over) moveTo(drag.target, peers(drag.target).indexOf(drag.over));
		drag = null;
	}
	function indicator(target: Target) {
		if (!drag || drag.target.section !== target.section || drag.target.group !== target.group || !drag.over) return '';
		const source = keyOf(drag.target);
		if (source === keyOf(target)) return 'opacity-50';
		if (drag.over !== keyOf(target)) return '';
		const ids = peers(target);
		return ids.indexOf(source) < ids.indexOf(drag.over) ? 'drop-after' : 'drop-before';
	}

	function moveKey(target: Target, event: KeyboardEvent) {
		if (!event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
		if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
		const ids = peers(target);
		const index = ids.indexOf(keyOf(target));
		if (index < 0 || ids.length < 2) return;
		event.preventDefault();
		event.stopPropagation();
		moveTo(target, index + (event.key === 'ArrowUp' ? -1 : 1));
	}

	// A browser can synthesize a click over the sheet after a long press.
	function touchEnd(e: TouchEvent) {
		if (held && e.cancelable) e.preventDefault();
	}
	function click(e: MouseEvent) {
		if (!held) return;
		e.preventDefault();
		e.stopPropagation();
		held = false;
	}

	return {
		openMenu, start, cancel, move, moveKey, grab, dragOver, drop, indicator, touchEnd, click,
		reset() { held = false; },
		cancelDrag() { drag = null; },
	};
}
