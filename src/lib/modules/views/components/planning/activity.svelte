<script lang="ts">
	import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
	import type { PlanningState, Section } from '#lib/shared/jira/planning-directory.ts';
	import { target } from './display.ts';
	import Feed from './feed.svelte';

	let { data, project, more, refresh }: {
		data: NonNullable<PlanningState['activity']>;
		project: boolean;
		more: (section: Section) => void;
		refresh: () => void;
	} = $props();
</script>

{#snippet notes(section: Section, name: string)}
	{@const { notes, feed } = data[section]}
	<section class="mb-5" aria-label={name}>
		<h2 class="mb-1 flex items-center gap-2 font-medium">
			{#if section === 'risks'}<TriangleAlert class="size-icon text-text-muted" />{/if}{name}
		</h2>
		{#each notes as note}
			<article class="border-t py-3">
				{#if note.date}<time class="text-small text-text-muted" datetime={note.date}>{target(note.date)}</time>{/if}
				<p class="whitespace-pre-wrap wrap-anywhere">{note.summary}</p>
				{#if note.description}<p class="mt-1 whitespace-pre-wrap text-text-muted wrap-anywhere">{note.description}</p>{/if}
			</article>
		{:else}
			{#if !feed.loading && !feed.unavailable && !feed.missing}
				{#if section === 'risks' && feed.more === undefined}
					<button class="min-h-control rounded-md text-link hover:underline pointer-coarse:min-h-11" onclick={() => more(section)}>Show open risks</button>
				{:else}
					<p class="text-text-muted">No {name.toLowerCase()} to show.</p>
				{/if}
			{/if}
		{/each}
		<Feed {feed} name={name.toLowerCase()} missing="Atlassian isn’t connected." more={() => more(section)} {refresh} />
	</section>
{/snippet}

<div class="mx-auto max-w-3xl px-4 py-4 md:px-8 md:py-8">
	{#if project}{@render notes('risks', 'Open risks')}{/if}
	{@render notes('updates', 'Updates')}
</div>
