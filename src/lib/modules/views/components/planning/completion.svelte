<script lang="ts">
	import type { PlanningEntry } from '#lib/shared/jira/planning-directory.ts';

	let { item, verbose = false }: { item: PlanningEntry; verbose?: boolean } = $props();
	const summary = $derived(`${item.done} of ${item.total} loaded issues done`);
</script>

{#if item.total}
	<span class="flex min-w-0 items-center justify-end gap-2 text-small text-text-muted tabular-nums" title={summary}>
		<span class="h-1 w-12 shrink overflow-hidden rounded-full bg-hover" aria-hidden="true">
			<span class="block h-full bg-accent" style:width="{100 * item.done / item.total}%"></span>
		</span>
		{#if verbose}
			{summary}
		{:else}
			<span class="sr-only">{summary}</span>
			<span class="shrink-0" aria-hidden="true">{item.done}/{item.total}</span>
		{/if}
	</span>
{:else if !verbose}
	<span class="text-right text-text-faint" title="No loaded issues">—</span>
{/if}
