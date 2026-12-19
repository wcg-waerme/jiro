<script lang="ts">
	import FunnelX from '@lucide/svelte/icons/funnel-x';
	import type { ContextRow } from '#lib/modules/issue/model/grouping.ts';
	import { StatusIcon } from '#lib/modules/issue/components/status-icon/index.ts';
	import IssueBranch from './issue-branch.svelte';

	let { row, depth, status, compact = false }: { row: ContextRow; depth?: number; status: boolean; compact?: boolean } = $props();
	const issue = $derived(row.context);
</script>

<!-- No data-key, button, picker or drag handle. A Jira reference may contain only a key. -->
<div
	data-context-key={issue.key}
	data-depth={depth}
	title="Outside filters · {issue.key} {issue.summary}"
	class="flex min-h-row min-w-0 shrink-0 select-none items-center gap-1.5 rounded-md bg-hover/60 px-2 text-small text-text-muted"
>
	{#if depth && row.parent}<IssueBranch {depth} parent={row.parent.key} {compact} />{/if}
	{#if status && issue.status.name}<StatusIcon cat={issue.status.cat} name={issue.status.name} />{/if}
	<span class="min-w-0 flex-1 truncate"><span class="tabular-nums">{issue.key}</span> {issue.summary}</span>
	<FunnelX class="size-icon-sm shrink-0" />
	<span class={compact ? 'sr-only' : 'shrink-0 text-tiny @max-[34rem]:sr-only'}>Outside filters</span>
</div>
