<script lang="ts">
	import Check from '@lucide/svelte/icons/check';

	// The row is the button. A pointer can hit the square directly, a keyboard uses X anywhere on the row.
	let { checked, visible }: { checked: boolean; visible: boolean } = $props();
</script>

<span
	data-mark
	title={checked ? 'Unmark (X)' : 'Mark for a bulk change (X)'}
	class="-m-1 grid size-6 shrink-0 place-items-center {visible ? '' : 'opacity-0 group-hover/row:opacity-100 group-focus-visible/row:opacity-100 pointer-coarse:hidden'}"
>
	<span class="grid size-3.5 place-items-center rounded-sm border {checked ? 'border-accent bg-accent text-on-accent' : 'border-text-faint'}">
		{#if checked}<Check class="size-3" strokeWidth={3} />{/if}
	</span>
</span>
