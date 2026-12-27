<script lang="ts">
	import Pencil from '@lucide/svelte/icons/pencil';
	import Link from '@lucide/svelte/icons/link';
	import { planningSaving } from '#lib/modules/views/model/index.ts';
	import Box from '@lucide/svelte/icons/box';
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import Target from '@lucide/svelte/icons/target';
	import type { PlanningItem, PlanningState } from '#lib/shared/jira/planning-directory.ts';
	import { statusLabel, target } from './display.ts';
	import Completion from './completion.svelte';
	import Feed from './feed.svelte';

	let { state, open, actions, issues, activity, more, refresh }: {
		state: PlanningState;
		actions?: (mode: 'edit' | 'link', owner: HTMLButtonElement) => void;
		open: (item: PlanningItem) => void;
		issues: () => void;
		activity: () => void;
		more: (source: 'jira' | 'graph' | 'children') => void;
		refresh: () => void;
	} = $props();

	const item = $derived(state.selected);
	const goal = $derived(state.kind === 'goal');
	const other = $derived(goal ? 'Projects' : 'Goals');
	const tool = 'ml-auto flex min-h-control shrink-0 items-center gap-1.5 rounded-md px-2 text-small text-text-muted hover:bg-hover hover:text-text disabled:opacity-50 pointer-coarse:min-h-11';
	const action = 'flex min-h-row w-full items-center gap-2 rounded-md px-2 text-left hover:bg-hover pointer-coarse:min-h-11';
</script>

{#snippet link(entry: PlanningItem)}
	{#if entry.kind === 'goal'}<Target class="size-icon shrink-0 text-text-muted" />{:else}<Box class="size-icon shrink-0 text-text-muted" />{/if}
	<span class="min-w-0 flex-1 truncate">{entry.label}</span>
	{#if entry.status}<span class="hidden max-w-[30%] truncate text-small text-text-muted @min-[28rem]:inline">{statusLabel(entry.status)}</span>{/if}
{/snippet}

<div class="mx-auto max-w-3xl px-2 py-4 md:px-6 md:py-8">
	{#if item}
		{#if goal && state.parent}
			{@const parent = state.parent}
			<button class="mb-1 flex min-h-control max-w-full items-center gap-1.5 rounded-md px-2 text-small text-text-muted hover:bg-hover pointer-coarse:min-h-11"
				title={parent.label} onclick={() => open(parent)}>
				<Target class="size-icon-sm shrink-0" />
				<span class="shrink-0">Parent goal</span>
				<ChevronRight class="size-icon-sm shrink-0" />
				<span class="truncate text-text">{parent.label}</span>
			</button>
		{/if}
		<div class="px-2">
			<div class="flex items-center gap-2 text-small text-text-muted">
				{#if goal}<Target class="size-icon shrink-0 text-accent" />Goal{:else}<Box class="size-icon shrink-0 text-accent" />Project{/if}
				{#if item.key && item.key !== item.label}<span class="truncate">{item.key}</span>{/if}
				{#if actions}
					<button class={tool} aria-haspopup="dialog" disabled={$planningSaving} onclick={e => actions?.('edit', e.currentTarget)}>
						<Pencil class="size-icon-sm" />Edit {state.kind}
					</button>
				{/if}
			</div>
			<h1 class="mt-1 text-xl leading-tight font-semibold wrap-anywhere md:text-2xl">{item.label}</h1>
			{#if item.status || item.targetDate || item.progress != null}
				<dl class="mt-4 flex flex-wrap gap-x-8 gap-y-3">
					{#if item.status}
						<div class="min-w-0"><dt class="text-small text-text-muted">Status</dt><dd class="wrap-anywhere">{statusLabel(item.status)}</dd></div>
					{/if}
					{#if item.targetDate}
						<div class="min-w-0"><dt class="text-small text-text-muted">Target</dt><dd class="wrap-anywhere">{target(item.targetDate)}</dd></div>
					{/if}
					{#if item.progress != null}
						<div>
							<dt class="text-small text-text-muted">Atlassian progress</dt>
							<dd class="flex items-center gap-2 tabular-nums">
								<progress class="h-1 w-16 accent-accent" aria-label="Atlassian progress" value={item.progress} max="100"></progress>
								{item.progress}%
							</dd>
						</div>
					{/if}
				</dl>
			{/if}
			{#if item.description}<p class="mt-4 whitespace-pre-wrap wrap-anywhere">{item.description}</p>{/if}
		</div>
		{#if state.activity?.updates.notes[0]}
			{@const note = state.activity.updates.notes[0]}
			<button class="mt-4 w-full rounded-lg border p-3 text-left hover:bg-hover" onclick={activity}>
				<span class="flex items-center gap-2 text-small text-text-muted">
					<span class="mr-auto font-medium">Latest update</span>
					{#if note.date}{target(note.date.slice(0, 10))}{/if}
					<ChevronRight class="size-icon-sm" />
				</span>
				<span class="mt-1 line-clamp-3 wrap-anywhere">{note.summary}</span>
			</button>
		{/if}
		<section class="mt-5 border-t pt-2" aria-label="Linked issues">
			<button class={action} onclick={issues}>
				<span class="mr-auto font-medium"><span class="sr-only">View linked </span>Issues</span>
				<Completion {item} verbose />
				<ChevronRight class="size-icon-sm shrink-0 text-text-muted" />
			</button>
			{#if !item.total && !state.jira.loading && !state.jira.unavailable && !state.jira.missing}
				<p class="px-2 py-1 text-small text-text-muted">{state.jira.more ? 'No matches on these pages.' : 'No visible linked issues.'}</p>
			{/if}
		</section>
	{/if}
	<Feed feed={state.jira} name="issues" missing="No visible Jira field for this {state.kind}." more={() => more('jira')} {refresh} />
	{#if item}
		<section class="mt-4 border-t pt-3" aria-label={other}>
			<div class="mb-1 flex items-center px-2">
				<h2 class="font-medium">{other}</h2>
				{#if actions}
					<button class={tool} aria-haspopup="dialog" disabled={$planningSaving} onclick={e => actions?.('link', e.currentTarget)}>
						<Link class="size-icon-sm" />Link {goal ? 'project' : 'goal'}
					</button>
				{/if}
			</div>
			{#each state.related as entry (entry.id)}
				<button class={action} title={entry.label} onclick={() => open(entry)}>
					{@render link(entry)}
					<span class="shrink-0 text-small text-text-muted">{entry.direct ? 'Direct' : 'Shared issues'}</span>
					<ChevronRight class="size-icon-sm shrink-0 text-text-faint" />
				</button>
			{:else}
				{#if !state.graph.loading && !state.jira.loading && !state.graph.unavailable && !state.jira.unavailable}
					<p class="px-2 py-1 text-small text-text-muted">{state.native ? 'No related ' + other.toLowerCase() + ' found.' : 'No ' + other.toLowerCase() + ' found through shared issues.'}</p>
				{/if}
			{/each}
		</section>
	{/if}
	<Feed feed={state.graph} name={other.toLowerCase()} more={() => more('graph')} {refresh} />
	{#if item && goal && (state.children.length || state.childrenFeed.more || state.childrenFeed.loading || state.childrenFeed.unavailable)}
		<section class="mt-4 border-t pt-3" aria-label="Subgoals">
			<h2 class="mb-1 px-2 font-medium">Subgoals</h2>
			{#each state.children as child (child.id)}
				<button class={action} title={child.label} onclick={() => open(child)}>
					{@render link(child)}
					<ChevronRight class="size-icon-sm shrink-0 text-text-faint" />
				</button>
			{/each}
			<Feed feed={state.childrenFeed} name="subgoals" more={() => more('children')} {refresh} />
		</section>
	{/if}
</div>
