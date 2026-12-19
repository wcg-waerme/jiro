<!--
  A bottom sheet, from fmc_frontend: a modal <dialog> whose panel rides a snap scroller, so a swipe down closes it as
  in iOS, Esc and a tap outside dismiss it, and it sits on the keyboard's top edge. For the phone; a wider screen
  shows the same content in a popover of its own.
-->
<script lang="ts">
	import { getContext, onMount, type Snippet } from 'svelte';

	interface Props {
		open?: boolean;
		onclose?: () => void;
		/** Its name for a screen reader. */
		label?: string;
		/** what stays put over the body: a title and the like. It sits outside the body's scroller, so a long list
		 *  scrolls under it instead of taking it along */
		header?: Snippet;
		/** A view menu may share its navigation strip. Editors and confirmations stay modal. */
		navigation?: boolean;
		children?: Snippet;
	}
	const { open = false, onclose, label, header, children, navigation = false }: Props = $props();
	const actions = getContext<Snippet<[dismiss?: () => void]> | undefined>('sheet-actions');

	let el = $state<HTMLDialogElement>();
	let scroller = $state<HTMLDivElement>();
	let dock = $state<HTMLDivElement>();
	let panel = $state<HTMLDivElement>();
	let travel = $state(0);
	// the keyboard's height over the layout viewport: iOS lays the keyboard over the page instead of resizing it
	let kb = $state(0);
	let armed = false;

	$effect(() => {
		if (!el || !scroller || !dock) return;
		if (open && !el.open) {
			// A keyboard shortcut can open a sheet during page navigation.
			// The outgoing screenshot otherwise intercepts the first tap on the new dialog.
			document.activeViewTransition?.skipTransition();
			el.showModal();
			scroller.scrollTop = dock.offsetHeight;
			travel = 1;
			armed = true;
			focusArmed = true;
		} else if (!open && el.open) dismiss();
	});

	// the sheet sits on the keyboard's top edge
	$effect(() => {
		const vv = window.visualViewport;
		if (!open || !vv) return;
		// from the dialog's own bottom edge: innerHeight and 100vh need not be the box it fills
		const fit = () => (kb = Math.max(0, (el?.getBoundingClientRect().bottom ?? innerHeight) - vv.height - vv.offsetTop));
		fit();
		vv.addEventListener('resize', fit);
		vv.addEventListener('scroll', fit);
		return () => {
			vv.removeEventListener('resize', fit);
			vv.removeEventListener('scroll', fit);
		};
	});

	// After Silk's nativeFocusScrollPrevention: a field inside never takes focus natively, since iOS then scrolls the
	// page to reveal it, but by focus({ preventScroll }); the sheet itself rises over the keyboard instead.
	// ponytail: no scrolling a field into view inside the body; add it when a sheet holds more than a screen of fields
	const NOT_TEXT = new Set(['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit']);
	const typable = (e: EventTarget | null): e is HTMLElement =>
		e instanceof HTMLTextAreaElement || (e instanceof HTMLInputElement && !NOT_TEXT.has(e.type)) || (e instanceof HTMLElement && e.isContentEditable);
	const keyboard = () => innerHeight - 200 > (visualViewport?.height ?? innerHeight);
	// the element's bottom edge lies within about its own height of the keyboard's top
	function nearKeyboard(e: HTMLElement) {
		const r = e.getBoundingClientRect();
		const gap = (visualViewport?.height ?? innerHeight) - r.bottom;
		return gap > -r.height / 2 && gap < r.height + 32;
	}

	// Until the first focus inside, focus sits on the dialog (autofocus, below), and iOS scrolling to keep it in view
	// fights the swipe. So the first touch in the panel moves focus onto the panel, before the browser focuses anything
	// itself; a field's native focus then arrives as the panel's focusout, where it is redone without the scroll.
	// Re-armed whenever focus leaves for nothing (the keyboard's Done).
	let focusArmed = true;

	// Read native movement, not the finger alone. A scroll inside a long picker must
	// reach its top and actually pull the outer sheet before it can dismiss it.
	let pull: { y: number; top: number } | null = null;
	function ontouchstart(e: TouchEvent) {
		pull = e.touches.length === 1 && scroller?.contains(e.target as Node)
			? { y: e.touches[0].clientY, top: scroller.scrollTop } : null;
		if (!focusArmed || !panel?.contains(e.target as Node)) return;
		focusArmed = false;
		panel.focus({ preventScroll: true });
	}

	// a tap on the field that still has focus with the keyboard down: iOS would scroll to reveal it again, so hand
	// focus to the panel first and let focusout redo it
	function ontouchend(e: TouchEvent) {
		const start = pull;
		pull = null;
		if (start && panel && scroller && !e.touches.length) {
			const threshold = Math.min(panel.offsetHeight * .45, 80);
			if (e.changedTouches[0].clientY - start.y >= threshold && start.top - scroller.scrollTop >= threshold) {
				// A full-screen snap can still be coasting after a short panel is gone.
				// Release the native modal now so that the next tap reaches the page.
				if (e.cancelable) e.preventDefault();
				el?.close();
				return;
			}
		}
		if (e.target === document.activeElement && typable(e.target) && !keyboard()) panel?.focus({ preventScroll: true });
	}

	function onfocusout(e: FocusEvent) {
		const from = e.target as HTMLElement;
		const to = e.relatedTarget;
		if (!to) focusArmed = true;
		if (!typable(to) || !panel?.contains(to) || 'twin' in from.dataset) return;
		if (typable(from) && nearKeyboard(from)) {
			// from field to field right over the keyboard: a stand-in off screen holds the keyboard up meanwhile; inside
			// the dialog, since a modal one makes the rest of the page inert
			const twin = from.cloneNode(false) as HTMLElement;
			twin.removeAttribute('id');
			twin.removeAttribute('name');
			twin.dataset.twin = '';
			twin.style.cssText = 'position: fixed; left: 0; top: 0; transform: translateY(-3000px) scale(0)';
			el?.append(twin);
			twin.focus({ preventScroll: true });
			setTimeout(() => {
				to.focus({ preventScroll: true });
				twin.remove();
			}, 32);
		} else to.focus({ preventScroll: true });
	}

	// the refocus loses the tapped caret position, so a field first focused gets its caret at the end, as Silk does
	const focused = new WeakSet<EventTarget>();
	function onfocusin(e: FocusEvent) {
		const f = e.target;
		if (!(f instanceof HTMLInputElement || f instanceof HTMLTextAreaElement)) return;
		if (!typable(f) || focused.has(f)) return;
		focused.add(f);
		try {
			f.setSelectionRange(f.value.length, f.value.length);
		} catch {
			// email and number fields have no selection
		}
	}

	function dismiss() {
		el?.close();
	}

	function onscroll() {
		if (!scroller || !dock) return;
		const max = dock.offsetHeight;
		travel = max > 0 ? Math.min(Math.max(scroller.scrollTop / max, 0), 1) : 0;
		if (armed && panel && (scroller.scrollTop <= 0 || max - scroller.scrollTop >= panel.offsetHeight + kb)) el?.close();
	}

	onMount(() => el?.blur());
</script>

<!-- autofocus on the dialog itself: otherwise showModal() focuses the first button inside, and the browser then nudges
     the scroller to keep it in view, fighting the snap scroll -->
<!-- the role spelled out: what looks for an open dialog (the page's keys, the tests) asks for [role=dialog] -->
<!-- svelte-ignore a11y_autofocus, a11y_no_redundant_roles -->
<dialog
	bind:this={el}
	role="dialog"
	class:with-actions={navigation && !!actions}
	aria-label={label}
	autofocus
	style:--travel={travel}
	style:--kb="{kb}px"
	onclose={() => {
		armed = false;
		travel = 0;
		onclose?.();
	}}
	oncancel={(e) => {
		e.preventDefault();
		dismiss();
	}}
	{ontouchstart}
	{ontouchend}
	ontouchcancel={() => (pull = null)}
	{onfocusout}
	{onfocusin}
>
	<div class="overlay"></div>
	<!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
	<div class="scroll" bind:this={scroller} {onscroll} onclick={dismiss}>
		<div class="spacer"></div>
		<div class="dock" bind:this={dock}>
			<!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
			<div class="sheet" tabindex="-1" bind:this={panel} onclick={(e) => e.stopPropagation()}>
				<div class="bleed"></div>
				<div class="grabber"></div>
				{#if header}<div class="head">{@render header()}</div>{/if}
				<div class="body" class:headed={header}>{@render children?.()}</div>
			</div>
		</div>
		<div class="tail"></div>
	</div>
	<!-- last, so it is the topmost fixed box at the top edge: that is the one Safari reads -->
	<div class="edge" aria-hidden="true"></div>
	{#if navigation && actions && open}{@render actions(dismiss)}{/if}
</dialog>

<style>
	dialog {
		margin: 0;
		border: none;
		outline: none; /* the dialog itself holds focus (autofocus above): no ring */
		padding: 0;
		width: 100vw;
		max-width: 100vw;
		/* every height below is a share of the dialog's: in a Safari tab 100vh is the viewport with its bars hidden,
		   taller than the one the dialog fills while they show, which pushed the panel's bottom under the toolbar */
		height: 100%;
		max-height: none;
		/* clip, not hidden: a hidden box is still a scroll container, and iOS Safari scrolls it itself (focus reveal on
		   showModal, chained rubber-band), which slid the clipped tail zone up into view */
		overflow: clip;
		background: transparent;
		color: var(--text);

		/* the overlay div fades with the travel instead: the backdrop can't be driven by it */
		&::backdrop {
			background: transparent;
		}
	}
	/* the home-screen app (no bars) makes 100% and all that is fixed short by the status bar: the screen's 100vh */
	@media (display-mode: standalone) {
		dialog {
			height: 100vh;
		}
	}
	.overlay {
		/* absolute, not fixed: as tall as the dialog, which a fixed box in the home-screen app is not */
		position: absolute;
		inset: 0;
		background: rgb(0 0 0 / 40%);
		pointer-events: none;
		opacity: var(--travel);
		/* --travel jumps straight to 1 on open; short enough that a drag still looks like it drives the fade */
		transition: opacity 0.2s ease-out;
	}
	/* iOS Safari tints its status bar and toolbar from a solid fixed box touching the top edge of the viewport, and keeps
	   its old colour under a viewport-sized dimming layer: a bright band over a dimmed page. So a strip of the colour
	   the scrim looks like over the page, only while the dialog is open; 12px tall with 5px on screen is the least
	   Safari samples. A direct child of the dialog: under a transform or a filter it would no longer be fixed.
	   https://gist.github.com/caelinsutch/4a484b1754344e330290eb364d6f008a */
	.edge {
		position: fixed;
		inset-inline: 0;
		top: -7px;
		height: 12px;
		pointer-events: none;
		background-color: color-mix(in srgb, black calc(var(--travel) * 40%), var(--surface));
		transition: background-color 0.2s ease-out;
	}
	.with-actions:has(:global([data-side-actions])) {
		.overlay, .edge { right: var(--side-actions); }
		.scroll { margin-right: var(--side-actions); }
		.sheet { padding-right: 0; }
	}
	.scroll {
		position: relative;
		height: 150%;
		overflow-y: scroll;
		overscroll-behavior-y: contain;
		overflow-x: hidden;
		scrollbar-width: none;
		/* When Back replaces a short list with a taller menu, anchoring its old first row would
		   also drag the dismissal scroller halfway closed. Only the inner list should anchor. */
		overflow-anchor: none;
		scroll-snap-type: y mandatory;

		&::-webkit-scrollbar {
			display: none;
		}
	}
	.spacer {
		height: calc(100% / 1.5);
		scroll-snap-align: start;
	}
	.dock {
		height: calc(100% / 1.5);
		display: flex;
		flex-direction: column;
		justify-content: flex-end;
		padding-bottom: var(--kb);
	}
	.tail {
		height: calc(50% / 1.5);
		scroll-snap-align: end;
	}
	.sheet {
		height: min-content;
		position: relative; /* the bleed layer is positioned against it */
		display: flex;
		flex-direction: column;
		width: min(30rem, 100%);
		/* the dock's content box: its height less the keyboard's padding */
		max-height: calc(100% - var(--action-inset-top) - 1.5rem);
		padding-inline: var(--safe-area-left) var(--action-inset-right);
		margin-inline: auto;
		outline: none;
		translate: 0 0;
		/* Keep controls in the viewport while opening. Revealing an offscreen control can otherwise
		   move the snap scroller to its closed position before the first tap lands. */
		transition: opacity 0.16s ease-out;
		@starting-style {
			opacity: 0;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.sheet {
			transition: none;
		}
	}
	.bleed {
		position: absolute;
		inset: 0 0 -50svh;
		z-index: -1;
		border-radius: 1.5rem 1.5rem 0 0;
		background: var(--surface);
		/* its own copy another half screen down: the sheet keeps its rubber-band, and a long pull up outran the bleed and
		   showed its edge. A shadow, since a longer box would add to the scroll range and let the sheet scroll past open */
		box-shadow: 0 50svh 0 var(--surface);
	}
	.grabber {
		width: 2.25rem;
		height: 0.25rem;
		margin: 0.5rem auto 0;
		border-radius: 625rem;
		background: color-mix(in srgb, var(--text) 20%, transparent);
	}
	.head {
		flex: none;
		-webkit-user-select: none;
		user-select: none;
		-webkit-touch-callout: none;
		padding: 0.5rem 1rem 0.75rem;
	}
	.body {
		flex: 1;
		min-height: 0;
		/* the one scroller: it runs to the screen's bottom and pads its own end past the home indicator, so the content
		   scrolls on under it rather than being cut above it. A title that must stay put is sticky in it, at `-top-2`: over this padding */
		overflow-y: auto;
		padding: 0.5rem 0.5rem calc(1rem + max(0px, var(--safe-area-bottom) - var(--kb)));

		&.headed {
			padding-top: 0;
		}
	}
</style>
