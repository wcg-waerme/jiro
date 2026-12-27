<script lang="ts">
	import LoaderCircle from '@lucide/svelte/icons/loader-circle';
	import type { PlanningFeed } from '#lib/shared/jira/planning-directory.ts';

	let { feed, name, missing, more, refresh }: {
		feed: PlanningFeed;
		name: string;
		missing?: string;
		more: () => void;
		refresh: () => void;
	} = $props();

	const action = 'min-h-control rounded-md px-2 text-link hover:bg-hover pointer-coarse:min-h-11';
</script>

{#if feed.loading || feed.unavailable || feed.more || (feed.missing && missing)}
	<div class="flex flex-wrap items-center gap-1 px-2 py-1 text-small text-text-muted" role="status">
		{#if feed.loading}
			<LoaderCircle class="size-icon-sm motion-safe:animate-spin" />Loading {name}…
		{:else if feed.unavailable}
			Couldn’t load {name}.
			<button class={action} onclick={refresh}>Retry</button>
		{:else if feed.missing}
			{missing}
		{:else if feed.more}
			<button class={action} onclick={more}>Load more {name}</button>
		{/if}
	</div>
{/if}
