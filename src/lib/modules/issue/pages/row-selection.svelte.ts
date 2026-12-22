// The hovered row, keyboard cursor, preview and targets for bulk changes are independent.
// Only pointer movement takes the cursor back from a keyboard-driven scroll.
export const rowFor = (k: string) => document.querySelector<HTMLElement>(`main [data-key="${CSS.escape(k)}"]`);
export const rendered = () => [...document.querySelectorAll<HTMLElement>('main [data-key]')].map((el) => el.dataset.key!);
export function focusRow(k: string) {
	const el = rowFor(k);
	el?.focus({ preventScroll: true });
	el?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

export function rowSelection(blocked: () => boolean) {
	let cursor = $state<string | null>(null);
	let hovered = $state<string | null>(null);
	let peek = $state<string | null>(null);
	const highlighted = $derived(hovered ?? peek ?? cursor);
	let lastPoint: { x: number; y: number } | undefined;
	function pointAt(e: PointerEvent) {
		if (e.pointerType !== 'mouse' || e.buttons) return;
		if (e.type === 'pointermove') {
			if (lastPoint && lastPoint.x === e.clientX && lastPoint.y === e.clientY) return;
			lastPoint = { x: e.clientX, y: e.clientY };
			delete document.documentElement.dataset.keys;
		} else if (!lastPoint || 'keys' in document.documentElement.dataset) return;
		if (blocked()) return;
		hovered = e.target instanceof Element ? e.target.closest<HTMLElement>('main [data-key]')?.dataset.key ?? null : null;
	}
	function lead(k: string) {
		document.documentElement.dataset.keys = '';
		hovered = null;
		cursor = k;
	}
	let marked = $state<string[]>([]);
	let markedFrom: string | null = null;
	function clearMarks() {
		marked = [];
		markedFrom = null;
	}
	function clearSelection() {
		clearMarks();
		cursor = hovered = null;
		// A restored button would still handle Enter natively after its highlight is gone.
		if (document.activeElement instanceof HTMLElement && document.activeElement.matches('main [data-key]')) {
			document.activeElement.blur();
		}
	}
	function retain(keep: (k: string) => boolean) {
		const remaining = marked.filter(keep);
		if (remaining.length !== marked.length) marked = remaining;
		if (markedFrom && !keep(markedFrom)) markedFrom = null;
		if (cursor && !keep(cursor)) cursor = null;
		if (hovered && !keep(hovered)) hovered = null;
	}
	function mark(k: string, range = false) {
		if (!rowFor(k)) return;
		cursor = k;
		if (range && markedFrom) {
			// Shift follows the order on screen, excluding collapsed groups and following the timeline's date order.
			const keys = rendered();
			const [a, b] = [keys.indexOf(markedFrom), keys.indexOf(k)].sort((x, y) => x - y);
			if (a >= 0) {
				marked = [...new Set([...marked, ...keys.slice(a, b + 1)])];
				return;
			}
		}
		marked = marked.includes(k) ? marked.filter((x) => x !== k) : [...marked, k];
		markedFrom = marked.includes(k) ? k : marked.at(-1) ?? null;
	}

	return {
		get cursor() { return cursor; },
		set cursor(value) { cursor = value; },
		get peek() { return peek; },
		set peek(value) { peek = value; },
		get highlighted() { return highlighted; },
		get marked() { return marked; },
		pointAt, lead, mark, retain, clearSelection,
		reset() {
			clearMarks();
			cursor = hovered = peek = null;
		},
		select(k: string) {
			hovered = null;
			cursor = k;
		}
	};
}

export type RowSelection = ReturnType<typeof rowSelection>;
