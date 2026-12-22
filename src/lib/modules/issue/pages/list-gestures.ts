import { onDestroy } from 'svelte';

export function listGestures(ctx: {
	inbox: boolean;
	find: HTMLInputElement | undefined;
	canGoBack: boolean;
	compact: boolean;
	back(): void;
	menuAt(target: EventTarget | null, x: number, y: number): boolean;
}) {
	// A touch screen's right click: a finger held still on a row or card (iOS sends no contextmenu for it). The menu
	// marks rows too, and while some are marked a tap marks more instead of opening: there is no ⌘-click
	let hold: { x: number; y: number; timer: ReturnType<typeof setTimeout>; done?: boolean } | null = null;
	let backStart: Touch | null = null;
	let dismissTap = false;
	function touchstart(e: TouchEvent) {
		backStart = null;
		dismissTap = false;
		clearTimeout(hold?.timer);
		hold = null;
		const el = e.target as Element;
		// A sheet inside the list owns its gestures, including horizontal swipes.
		if (el.closest('dialog, [role=dialog]')) return;
		const field = ctx.inbox ? document.querySelector<HTMLInputElement>('#inbox input[type=search]') : ctx.find;
		if (field && document.activeElement === field && el.closest('[data-key]')) {
			dismissTap = true;
			field.blur();
			return;
		}
		// Leave Safari's edge gesture, text selection and horizontally scrollable content alone.
		const finger = e.touches[0];
		if (e.touches.length === 1 && (ctx.canGoBack) && (ctx.compact || matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone || finger.clientX > 24) && finger.clientX < innerWidth * .4 &&
			!el.closest('input,select,textarea:focus,[contenteditable=true]:focus-within,[role=separator],[draggable=true]')) {
			let scroll: Element | null = el;
			while (scroll && scroll !== e.currentTarget && !(scroll.scrollWidth > scroll.clientWidth && /auto|scroll/.test(getComputedStyle(scroll).overflowX))) scroll = scroll.parentElement;
			if (scroll === e.currentTarget) backStart = finger;
		}
		const { clientX: x, clientY: y, target } = e.touches[0];
		hold = ctx.inbox || e.touches.length > 1 ? null : { x, y, timer: setTimeout(() => hold && (hold.done = ctx.menuAt(target, x, y)) && navigator.vibrate?.(10), 450) };
	}
	function touchmove(e: TouchEvent) {
		// a scroll, not a hold
		if (hold && !hold.done && Math.hypot(e.touches[0].clientX - hold.x, e.touches[0].clientY - hold.y) > 10) clearTimeout(hold.timer);
	}
	function touchend(e: TouchEvent) {
		clearTimeout(hold?.timer);
		const start = backStart;
		backStart = null;
		if (e.type === 'touchend' && start && !hold?.done && e.changedTouches[0].clientX - start.clientX > 70 &&
			Math.abs(e.changedTouches[0].clientY - start.clientY) < 38) {
			if (e.cancelable) e.preventDefault();
			ctx.back();
		}
		if (dismissTap && e.cancelable) e.preventDefault();
		// the finger lifting after the menu came up is not a tap on the row
		if (hold?.done && e.cancelable) e.preventDefault();
		hold = null;
	}

	onDestroy(() => clearTimeout(hold?.timer));
	return {
		touchstart, touchmove, touchend,
		get dismissTap() { return dismissTap; },
		clearTap: () => { dismissTap = false; }
	};
}
