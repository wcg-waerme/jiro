<script lang="ts">
	let { depth, parent, compact = false }: { depth: number; parent: string; compact?: boolean } = $props();
</script>

<!-- Keep a guide for each level up to the fourth, leaving space for the title in narrow columns. -->
<span class="relative flex shrink-0 self-stretch {compact ? '[--step:0.625rem]' : '[--step:1.5rem] @max-[34rem]:[--step:1rem]'}" title="Child of {parent}">
	{#each Array(Math.min(depth - 1, 3)) as _}
		<span class="w-[var(--step)] border-l border-accent/20"></span>
	{/each}
	<span class="h-1/2 w-[var(--step)] rounded-bl-md border-b border-l border-accent/50"></span>
	<span class="sr-only">Child of {parent}</span>
</span>
