<script lang="ts">
	import type { Snippet } from 'svelte';
	import { cubicOut } from 'svelte/easing';
	import { scale } from 'svelte/transition';
	import type { Box } from '#lib/shared/helpers/ui.ts';

	// A popup at a box on screen (an element's, the caret's, the pointer's), placed by CSS anchor positioning: the box is
	// an invisible anchor, and the browser flips the popup above or leftwards when it doesn't fit (`anchored` in app.css).
	let {
		anchor,
		el = $bindable(),
		class: cls = '',
		/** `tip`: centred under the box, as a tooltip. */
		tip = false,
		children,
		...rest
	}: { anchor: Box | string; el?: HTMLElement; class?: string; tip?: boolean; children: Snippet; [attr: string]: unknown } = $props();

	const id = $props.id();
	const name = $derived(typeof anchor === 'string' ? anchor : '--' + id);
	// opens growing out of a little smaller; global, as the popup comes with whatever {#if} holds it. No out: a closing
	// popup kept in the page a moment would keep the focus and the keys meant for the page
	const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
	const grow = { start: 0.94, duration: still ? 0 : 160, easing: cubicOut };
</script>

{#if typeof anchor !== 'string'}
<span class="pointer-events-none fixed" style:left="{anchor.left}px" style:top="{anchor.top}px" style:width="{anchor.right - anchor.left}px" style:height="{anchor.bottom - anchor.top}px" style:anchor-name={name}></span>
{/if}
<div bind:this={el} class="{tip ? 'anchored-tip' : 'anchored'} {cls}" style:position-anchor={name} in:scale|global={grow} {...rest}>
	{@render children()}
</div>
