<script lang="ts">
	import ArrowDown from '@lucide/svelte/icons/arrow-down';
	import ArrowUp from '@lucide/svelte/icons/arrow-up';
	import Box from '@lucide/svelte/icons/box';
	import Target from '@lucide/svelte/icons/target';
	import { StatusIcon } from '#lib/modules/issue/components/status-icon/index.ts';
	import { JiraIcon } from '#lib/shared/components/jira-icon/index.ts';
	import type { PlanningItem, PlanningOptions, PlanningState } from '#lib/shared/jira/planning-directory.ts';
	import Completion from './completion.svelte';
	import { columns, filtered, reset, statusLabel, target, type Change, type Sort, type display } from './display.ts';

	let { state, visible, options, open, onissue, change }: {
		state: PlanningState;
		visible: ReturnType<typeof display>;
		options: PlanningOptions;
		open: (entry: PlanningItem) => void;
		onissue: (key: string) => void;
		change: Change;
	} = $props();

	const order = $derived(options.sort ?? 'name');
	const rowClass = 'flex min-h-row w-full items-center gap-2 rounded-md px-2 py-1 text-left hover:bg-hover pointer-coarse:min-h-11';
	const statusClass = 'hidden w-28 truncate @min-[32rem]:block';
	const dateClass = 'hidden w-24 truncate @min-[40rem]:block';
	const issuesClass = 'w-24 shrink-0 text-right @max-[24rem]:w-16';
	const subject = $derived(state.detail ? 'issues' : state.kind + 's');
</script>

{#snippet sort(column: Sort, style: string)}
	{@const active = order === column}
	<button class="min-h-control rounded-md hover:text-text pointer-coarse:min-h-11 {style}"
		title={column === 'issues' ? 'Loaded issues done / total' : columns[column]}
		onclick={() => change({ sort: column, desc: active && !options.desc })}>
		{columns[column]}
		{#if active}
			{#if options.desc}<ArrowDown class="inline size-icon-sm" />{:else}<ArrowUp class="inline size-icon-sm" />{/if}
			<span class="sr-only">{options.desc ? 'descending' : 'ascending'}</span>
		{/if}
	</button>
{/snippet}

{#if visible.count}
	{#if !state.detail}
		<div class="mb-1 flex items-center gap-2 border-b px-2 text-small text-text-muted">
			{@render sort('name', 'min-w-0 flex-1 text-left')}
			{#if state.native}
				{@render sort('status', statusClass + ' text-left')}
				{@render sort('date', dateClass + ' text-left')}
			{/if}
			{@render sort('issues', issuesClass)}
		</div>
	{/if}
	{#each visible.groups as [group, rows] (group)}
		{#if options.group}
			<h2 class="flex items-center gap-2 rounded-md bg-column px-2 py-1.5 text-small font-medium">
				<span class="truncate">{state.detail ? group || 'No status' : statusLabel(group)}</span>
				<span class="text-text-muted tabular-nums">{rows.length}</span>
			</h2>
		{/if}
		{#each rows as row ('issue' in row ? row.issue.key : row.id)}
			{#if 'issue' in row}
				{@const issue = row.issue}
				<button class={rowClass} title="{issue.key} {issue.summary}" onclick={() => onissue(issue.key)}>
					<StatusIcon cat={issue.status.cat} name={issue.status.name} />
					<JiraIcon url={issue.typeIcon} title={issue.type} />
					<span class="max-w-[30%] truncate text-small text-text-muted tabular-nums">{issue.key}</span>
					<span class="min-w-0 flex-1 truncate">{issue.summary}</span>
					<span class="{statusClass} text-small text-text-muted" aria-hidden="true">{issue.status.name}</span>
				</button>
			{:else}
				<button class={rowClass} title={row.key && row.key !== row.label ? row.key + ' ' + row.label : row.label} onclick={() => open(row)}>
					{#if row.kind === 'goal'}<Target class="size-icon shrink-0 text-text-muted" />{:else}<Box class="size-icon shrink-0 text-text-muted" />{/if}
					<span class="min-w-0 flex-1">
						<span class="flex items-center gap-2">
							<span class="truncate">{row.label}</span>
							{#if row.key && row.key !== row.label}
								<span class="hidden max-w-[35%] shrink-0 truncate text-small text-text-muted @min-[26rem]:block">{row.key}</span>
							{/if}
						</span>
						{#if row.status || row.targetDate}
							<span class="block truncate text-small text-text-muted @min-[40rem]:hidden">
								{#if row.status}<span class="@min-[32rem]:hidden">{statusLabel(row.status)}{row.targetDate ? ' · ' : ''}</span>{/if}
								{row.targetDate ? target(row.targetDate) : ''}
							</span>
						{/if}
					</span>
					{#if state.native}
						<span class="{statusClass} text-small text-text-muted">{row.status ? statusLabel(row.status) : '—'}</span>
						<span class="{dateClass} text-small text-text-muted tabular-nums">{row.targetDate ? target(row.targetDate) : '—'}</span>
					{/if}
					<span class={issuesClass}><Completion item={row} /></span>
				</button>
			{/if}
		{/each}
	{/each}
{:else if !state.jira.loading && (state.detail || !state.graph.loading)}
	{#if !state.detail && options.scope && (state.graph.missing || state.graph.unavailable)}
		<p class="p-4 text-center text-text-muted">This Atlassian filter is unavailable.</p>
	{:else if filtered(options)}
		<div class="flex flex-col items-center gap-2 p-4 text-text-muted">
			No matching {subject} on these pages.
			<button class="min-h-control rounded-md px-2 text-link hover:bg-hover pointer-coarse:min-h-11" onclick={() => change(reset)}>Clear filters</button>
		</div>
	{:else if !state.jira.unavailable && !state.jira.missing && (state.detail || !state.graph.unavailable)}
		<p class="p-4 text-center text-text-muted">
			{#if state.jira.more || (!state.detail && state.graph.more)}No {subject} on these pages.
			{:else if state.detail || !state.native}No visible linked {subject}.
			{:else}No visible {subject}.{/if}
		</p>
	{/if}
{/if}
