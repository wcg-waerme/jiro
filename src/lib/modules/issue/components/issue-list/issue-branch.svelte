<script lang="ts">
	import CornerDownRight from '@lucide/svelte/icons/corner-down-right';

	let { depth, parent }: { depth: number; parent: string } = $props();
</script>

<!-- Cap the visual indent so even deep trees leave space for the title on a phone. -->
<span class="flex shrink-0 justify-end text-text-faint" style:width="{1 + Math.min(depth - 1, 3) * 0.625}rem" title="Child of {parent}">
	<CornerDownRight class="size-icon-sm" /><span class="sr-only">Child of {parent}</span>
</span>
