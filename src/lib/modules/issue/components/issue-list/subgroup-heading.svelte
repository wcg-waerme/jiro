<script lang="ts">
	let { head }: { head: { label: string; count: number } } = $props();
</script>

<h3 class="flex h-8 min-w-0 shrink-0 items-center gap-2 px-2 text-small font-medium text-text-muted" data-subgroup>
	<span class="truncate" title={head.label}>{head.label}</span>
	<span class="shrink-0 text-text-faint tabular-nums">{head.count}</span>
</h3>
