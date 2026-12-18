<script lang="ts">
	import { rem } from '#lib/shared/helpers/ui.ts';

	/** Widths in rem, so a panel scales with the root font-size like the rest; the pointer moves in px. */
	let {
		width = $bindable(),
		min,
		max,
		initial,
		edge,
		label,
		class: cls = ''
	}: {
		width: number;
		min: number;
		max: number;
		/** What a double click puts back. */
		initial: number;
		/** The panel's edge the handle sits on: dragging it away from the panel widens it. */
		edge: 'left' | 'right';
		label: string;
		class?: string;
	} = $props();

	let from = $state<{ x: number; w: number; px: number } | null>(null);
	const clamp = (w: number) => Math.round(Math.min(max, Math.max(min, w)) * 16) / 16;
	const set = (w: number) => (width = clamp(w));

	function down(e: PointerEvent) {
		if (e.button) return;
		e.preventDefault(); // no text selection while dragging
		(e.currentTarget as Element).setPointerCapture(e.pointerId);
		from = { x: e.clientX, w: width, px: rem() };
	}
	function move(e: PointerEvent) {
		if (!from) return;
		const d = (e.clientX - from.x) / from.px;
		width = clamp(from.w + (edge === 'right' ? d : -d));
	}
	const up = () => (from = null);
	// at its least or most the handle says the one way it can still go, as macOS does
	const cursor = $derived(width <= min ? (edge === 'right' ? 'e-resize' : 'w-resize') : width >= max ? (edge === 'right' ? 'w-resize' : 'e-resize') : 'col-resize');
	function key(e: KeyboardEvent) {
		const by = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
		if (!by) return;
		e.preventDefault();
		set(width + (edge === 'right' ? by : -by));
	}
</script>

<!-- a strip astride the panel's edge, wider than it looks; the line lights on hover, focus and drag -->
<!-- a focusable separator is ARIA's window splitter, an interactive widget, which Svelte's a11y rules don't know -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
<div
	style:cursor={cursor}
	class="group absolute inset-y-0 z-10 w-2 touch-none select-none outline-none pointer-coarse:w-6 pointer-coarse:before:absolute pointer-coarse:before:inset-y-[calc(50%-0.75rem)] pointer-coarse:before:left-1/2 pointer-coarse:before:w-1 pointer-coarse:before:-translate-x-1/2 pointer-coarse:before:rounded-full pointer-coarse:before:bg-text-faint {edge === 'right' ? '-right-1 pointer-coarse:-right-3' : '-left-1 pointer-coarse:-left-3'} {cls}"
	role="separator"
	aria-orientation="vertical"
	aria-label={label}
	aria-valuenow={width}
	aria-valuemin={min}
	aria-valuemax={max}
	tabindex="0"
	title="Drag to resize, double-click to reset"
	onpointerdown={down}
	onpointermove={move}
	onpointerup={up}
	onpointercancel={up}
	onlostpointercapture={up}
	ondblclick={() => set(initial)}
	onkeydown={key}
>
	<div class="mx-auto h-full w-px transition-colors delay-100 group-hover:bg-accent/60 group-focus-visible:bg-accent {from ? 'bg-accent' : ''}"></div>
</div>
