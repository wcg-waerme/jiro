<script lang="ts">
	import type { Snippet } from 'svelte';
	import ChevronLeft from '@lucide/svelte/icons/chevron-left';
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import Link from '@lucide/svelte/icons/link';
	import Menu from '@lucide/svelte/icons/menu';
	import X from '@lucide/svelte/icons/x';
	import RefreshCw from '@lucide/svelte/icons/refresh-cw';
	import type { PlanningItem, PlanningKind, PlanningOptions, PlanningState } from '#lib/shared/jira/planning-directory.ts';
	import { display, scopes, titles, type Change } from './display.ts';
	import Controls from './controls.svelte';
	import Activity from './activity.svelte';
	import type { Source } from '#lib/modules/views/model/planning.model.ts';
	import Feed from './feed.svelte';
	import Overview from './overview.svelte';
	import Results from './results.svelte';

	let { state, open, list, back, copy, onmenu, onissue, more, refresh, options, change, connect }: {
		state: PlanningState;
		open: (item: PlanningItem) => void;
		list: (kind: PlanningKind) => void;
		back: () => void;
		copy: (text: string) => void;
		onmenu?: () => void;
		onissue: (key: string) => void;
		more: (source: Source) => void;
		refresh: () => void;
		options: PlanningOptions;
		change: Change;
		connect?: Snippet;
	} = $props();

	const title = $derived(titles[state.kind]);
	const activity = $derived(options.tab === 'activity' && state.activity);
	const scope = $derived(!state.detail && options.scope);
	const overview = $derived(state.detail && !activity && options.tab !== 'issues');
	const visible = $derived(display(state.detail ? state.rows : state.items,
		state.detail || state.native ? options : { ...options, status: '', active: false }));
	const busy = $derived(!!(state.jira.loading || state.graph.loading || state.childrenFeed.loading));
	const icon = 'grid size-control shrink-0 place-items-center rounded-md text-text-muted hover:bg-hover hover:text-text pointer-coarse:size-11';
	const tab = (on: boolean) => `min-h-control rounded-md px-2 text-small whitespace-nowrap pointer-coarse:min-h-11 pointer-coarse:min-w-11 @max-[21rem]:px-1 ${on ? 'bg-selected font-medium text-text' : 'text-text-muted hover:bg-hover'}`;
	let scroller: HTMLDivElement;
	function switchTab(tab: PlanningOptions['tab']) {
		if ((options.tab ?? 'overview') === tab) return;
		scroller.scrollTop = 0;
		change({ tab });
	}
</script>

<header class="@container shrink-0 border-b px-2 pb-1 md:px-3">
	<div class="flex min-h-11 items-center gap-1">
		{#if onmenu}<button class={icon} aria-label="Menu" onclick={onmenu}><Menu class="size-icon" /></button>{/if}
		<button class={icon} aria-label="Back" title="Back" onclick={back}><ChevronLeft class="size-icon" /></button>
		{#if state.detail}
			<button class="min-h-control shrink-0 rounded-md px-1 text-text-muted hover:bg-hover pointer-coarse:min-h-11" onclick={() => list(state.kind)}>{title}</button>
			{#if state.selected}
				<ChevronRight class="size-icon-sm shrink-0 text-text-faint" />
				<span class="min-w-0 flex-1 truncate font-medium">{state.selected.key ?? state.selected.label}</span>
			{/if}
		{:else}
			<h1 class="min-w-0 flex-1 truncate px-1 font-semibold">{title}</h1>
		{/if}
		<div class="ml-auto flex items-center gap-1">
			{#if !state.detail && connect}
				<div class="max-w-[42cqw] [&>button]:max-w-full">{@render connect()}</div>
			{/if}
			{#if state.detail && state.selected}
				<button class={icon} aria-label="Copy link" title="Copy link" onclick={() => copy(location.origin + location.pathname + location.hash)}>
					<Link class="size-icon-sm" />
				</button>
			{/if}
			<button class={icon} aria-label="Refresh" title="Refresh" onclick={refresh} disabled={busy}>
				<RefreshCw class="size-icon-sm {busy ? 'motion-safe:animate-spin' : ''}" />
			</button>
		</div>
	</div>
	<div class="flex flex-wrap items-center justify-between gap-1 @max-[21rem]:gap-x-0">
		<div class="flex min-w-0 items-center gap-0.5 @max-[21rem]:gap-0">
			{#if state.detail}
				<button class={tab(overview)} aria-pressed={overview} onclick={() => switchTab('overview')}>Overview</button>
				<button class={tab(options.tab === 'issues')} aria-pressed={options.tab === 'issues'} onclick={() => switchTab('issues')}>Issues</button>
				{#if state.activity}
					<button class={tab(!!activity)} aria-pressed={!!activity} onclick={() => switchTab('activity')}>Activity</button>
				{/if}
			{:else if state.native}
				<button class={tab(!options.active)} aria-label="All {title.toLowerCase()}" aria-pressed={!options.active} onclick={() => change({ active: false })}>
					All<span class="@max-[18rem]:hidden"> {title.toLowerCase()}</span>
				</button>
				<button class={tab(!!options.active)} aria-pressed={!!options.active} onclick={() => change({ active: true })}>Active</button>
			{:else if !scope}
				<span class="truncate px-1 text-small text-text-muted">From Jira issues</span>
			{/if}
		</div>
		{#if state.detail}{@render connect?.()}{/if}
		{#if scope}
			<button class="flex min-h-control max-w-full items-center gap-1 rounded-md bg-accent-tint px-2 text-small text-link hover:bg-hover pointer-coarse:min-h-11"
				aria-label="Clear {scopes[scope]}" onclick={() => change({ scope: undefined })}>
				<span class="truncate">{scopes[scope]}</span>
				<X class="size-icon-sm shrink-0" />
			</button>
		{/if}
		{#if !overview && !activity}
			{#key state.detail ? state.selected?.id : state.kind}
				<Controls {state} {options} {change} count={visible.count} />
			{/key}
		{/if}
	</div>
</header>

<div bind:this={scroller} data-issue-scroll="planning" class="@container min-h-0 flex-1 overflow-y-auto scroll-pb-[calc(var(--page-bottom)+var(--tab-bar))] px-1.5 pb-[calc(0.75rem+var(--page-bottom)+var(--tab-bar))]">
	{#if state.detail && !state.selected && !busy}
		<p class="p-4 text-text-muted">This {state.kind} is unavailable.</p>
	{/if}
	{#if activity}
		<Activity data={activity} project={state.kind === 'project'} {more} {refresh} />
	{:else if overview}
		<Overview {state} {open} issues={() => switchTab('issues')} activity={() => switchTab('activity')} {more} {refresh} />
	{:else}
		{#if !state.detail || state.selected}
			<Results {state} {visible} {options} {open} {onissue} {change} />
		{/if}
		{#if !state.detail}
			<Feed feed={state.graph} name={title.toLowerCase()} more={() => more('graph')} {refresh} />
		{/if}
		<Feed feed={state.jira} name="issues" missing="No visible Jira field for {title.toLowerCase()}." more={() => more('jira')} {refresh} />
	{/if}
</div>
