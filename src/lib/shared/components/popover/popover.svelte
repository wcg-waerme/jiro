<script lang="ts">
	import type { Snippet } from 'svelte';
	import { dismissOn, type Box } from '#lib/shared/helpers/ui.ts';
	import { Popup } from '#lib/shared/components/popup/index.ts';
	import { Sheet } from '#lib/shared/components/sheet/index.ts';

	// What a button opens (a picker, a menu): a popup at the button, closed by a press outside; on a phone a bottom
	// sheet, as iOS's own menus are: under the thumb, swiped down to close, and no keyboard or scroll shuts it.
	let {
		anchor,
		owner,
		label,
		class: cls = '',
		head,
		children,
		onanchorscroll,
		onclose
	}: {
		anchor: Box;
		/** The element that opened it: a press there is left to its own click, which toggles it. */
		owner?: Element;
		label?: string;
		/** The popup's box; the sheet has its own. */
		class?: string;
		/** What stays put over a list that scrolls. */
		head?: Snippet;
		children: Snippet;
		/** Reposition a live anchor instead of closing when focusing a field scrolls the parent. */
		onanchorscroll?: () => void;
		onclose: () => void;
	} = $props();

	// as it opened: a phone turned on its side keeps its sheet
	let el = $state<HTMLElement>();
	const phone = matchMedia('(max-width: 767px)').matches;
	let open = $state(true);
	/** Close the native dialog before notifying the owner. */
	export const close = () => (phone ? (open = false) : onclose());

	$effect(() => (phone ? undefined : dismissOn(() => [el, owner], onclose, onanchorscroll)));
</script>

{#if phone}
	<Sheet navigation={owner?.hasAttribute('data-side-trigger') || !!owner?.closest('[data-side-menu], #inbox')} {open} {label} header={head} {onclose}>{@render children()}</Sheet>
{:else}
	<Popup {anchor} data-side-popup={owner?.hasAttribute('data-side-trigger') || undefined} bind:el class="z-40 flex flex-col rounded-lg border bg-card text-text shadow-xl {cls}" role="dialog" aria-label={label}>
		{@render head?.()}
		{@render children()}
	</Popup>
{/if}
