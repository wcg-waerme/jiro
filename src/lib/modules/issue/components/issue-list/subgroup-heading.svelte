<script lang="ts">
	import type { Subgroup } from '#lib/modules/issue/model/index.ts';
	import GroupIcon from './group-icon.svelte';

	let { head }: { head: Subgroup } = $props();
</script>

<h3 class="flex h-8 min-w-0 shrink-0 items-center gap-2 px-2 text-small font-medium text-text-muted" data-subgroup>
	<GroupIcon icon={head.icon} />
	<span class="truncate" title={head.label}>{head.label}</span>
	<span class="shrink-0 text-text-faint tabular-nums">{head.count}</span>
</h3>
