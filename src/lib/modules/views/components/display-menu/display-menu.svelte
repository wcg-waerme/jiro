<script lang="ts">
	import Calendar from '@lucide/svelte/icons/calendar';
	import CalendarPlus from '@lucide/svelte/icons/calendar-plus';
	import CircleDashed from '@lucide/svelte/icons/circle-dashed';
	import CircleUser from '@lucide/svelte/icons/circle-user';
	import Clock from '@lucide/svelte/icons/clock';
	import Flag from '@lucide/svelte/icons/flag';
	import GitPullRequest from '@lucide/svelte/icons/git-pull-request';
	import Hash from '@lucide/svelte/icons/hash';
	import Shapes from '@lucide/svelte/icons/shapes';
	import Tag from '@lucide/svelte/icons/tag';
	import UserPen from '@lucide/svelte/icons/user-pen';
	import RefreshCw from '@lucide/svelte/icons/refresh-cw';
	import ChartColumn from '@lucide/svelte/icons/chart-column';
	import ChartGantt from '@lucide/svelte/icons/chart-gantt';
	import Columns3 from '@lucide/svelte/icons/columns-3';
	import List from '@lucide/svelte/icons/list';
	import { GROUPS, ORDERS, defaultDirection, type Direction, type Grouping, type Ordering } from '#lib/modules/issue/model/grouping.ts';
	import { me } from '#lib/modules/session/model/index.ts';
	import {
		displayDrafts, displays, followTeam, personalLayouts, PROPS, setDisplay, sharedFilters, shownProps,
		teamCatalog, teamError, TIMELINE_PROPS, type Mode
	} from '#lib/modules/views/model/index.ts';
	import type { Box } from '#lib/shared/helpers/ui.ts';
	import { Popover } from '#lib/shared/components/popover/index.ts';
	import { SettingsStatus } from '#lib/modules/views/components/settings-status/index.ts';

	// Display: list or board, grouping, ordering, the properties a row shows; and saving the view as it is now
	let {
		anchor,
		owner,
		view,
		mode,
		group,
		onsave,
		saving,
		onrefresh,
		onmore,
		count,
		onclose
	}: { anchor: Box; owner: Element; /** The view's id. */ view: string; mode: Mode; /** The view's grouping when its Display has none. */ group: Grouping; /** Save as a view of this name. */ onsave: (name: string) => void; saving: boolean; count: number; onrefresh: () => void; onmore?: () => void; onclose: () => void } = $props();

	const display = $derived($displays[view] ?? {});
	const show = $derived(shownProps({ ...display, mode }, view));
	const primary = $derived(mode === 'board' ? 'status' : display.group ?? group);
	const secondary = $derived(mode === 'board' ? display.boardSubgroup : display.subgroup);
	const order = $derived(display.order ?? 'jira');
	const direction = $derived(display.direction ?? defaultDirection(order));
	const groups = Object.entries(GROUPS);
	function pickGroup(value: Grouping) {
		setDisplay(view, value === secondary || value === 'none' ? { group: value, subgroup: 'none' } : { group: value });
	}
	function pickSubgroup(value: Grouping) {
		setDisplay(view, mode === 'board' ? { boardSubgroup: value } : { subgroup: value });
	}
	// a mode is a tile, its icon over its name: four names in a row do not fit beside their icons
	const seg = 'flex flex-col items-center gap-1 rounded-md py-2 text-small';
	const row = 'flex items-center justify-between gap-2 text-text-muted';
	// both selects as wide as each other
	const sel = 'h-control min-w-0 w-44 max-w-[63%] truncate rounded-md border bg-card pl-2 text-text hover:bg-hover pointer-coarse:min-h-11';
	const properties = {
		key: ['Key', Hash], status: ['Status', CircleDashed], priority: ['Priority', Flag], type: ['Type', Shapes],
		labels: ['Labels', Tag], assignee: ['Assignee', CircleUser], reporter: ['Reporter', UserPen],
		due: ['Due date', Calendar], created: ['Created', CalendarPlus], updated: ['Updated', Clock]
	} as const;
	const hint = $derived(mode === 'board' ? 'Nest matching children under their parent in each Jira column.' :
		primary === 'none' ? 'Nest matching children under their parent.' : 'Nest matching children within groups. Use No grouping for the full tree.');
	const chip = (on: boolean) => `inline-flex h-chip items-center gap-1.5 rounded-md border px-2 text-small ${on ? 'border-transparent bg-accent-tint text-text' : 'text-text-muted hover:bg-hover hover:text-text'}`;
	let name = $state('');
</script>

<Popover {anchor} {owner} label="Display" class="w-80" {onclose}>
<!-- Scroll inside the anchored popup. On a phone the sheet already provides its own scroll area. -->
<div class="flex flex-col gap-3 p-3 md:max-h-[calc(100dvh-7rem)] md:overflow-y-auto max-md:p-1.5">
	<div class="grid grid-cols-4 gap-0.5 rounded-lg bg-column p-0.5">
		{#each [{ m: 'list', label: 'List', Icon: List }, { m: 'board', label: 'Board', Icon: Columns3 }, { m: 'insights', label: 'Insights', Icon: ChartColumn }, { m: 'timeline', label: 'Timeline', Icon: ChartGantt }] as const as { m, label, Icon } (m)}
			<button class="{seg} {mode === m ? 'bg-selected text-text' : 'text-text-muted hover:bg-hover hover:text-text'}" aria-pressed={mode === m} title="{label} (G {m[0].toUpperCase()})" onclick={() => setDisplay(view, { mode: m })}><Icon class="size-icon" />{label}</button>
		{/each}
	</div>
	{#if mode !== 'insights'}
		<div class="flex flex-col gap-2">
			{#if mode !== 'board'}
				<label class={row}>
					Grouping
					<select class={sel} value={primary} onchange={(e) => pickGroup(e.currentTarget.value as Grouping)}>
						{#each groups as [id, label] (id)}<option value={id}>{label}</option>{/each}
					</select>
				</label>
			{/if}
			{#if primary !== 'none'}
				<label class={row}>
					Subgroup
					<select class={sel} value={!secondary || secondary === primary ? 'none' : secondary} onchange={(e) => pickSubgroup(e.currentTarget.value as Grouping)}>
						<option value="none">None</option>
						{#each groups.filter(([id]) => id !== primary && id !== 'none') as [id, label] (id)}<option value={id}>{label}</option>{/each}
					</select>
				</label>
			{/if}
			<label class={row}>
				Ordering
				<select class={sel} value={order} onchange={(e) => setDisplay(view, { order: e.currentTarget.value as Ordering })}>
					{#each Object.entries(ORDERS) as [id, label] (id)}<option value={id}>{label}</option>{/each}
				</select>
			</label>
			{#if order !== 'jira'}
				<label class={row}>
					Direction
					<select class={sel} value={direction} onchange={(e) => setDisplay(view, { direction: e.currentTarget.value as Direction })}>
						<option value="asc">{order === 'priority' ? 'Highest first' : 'Ascending'}</option>
						<option value="desc">{order === 'priority' ? 'Lowest first' : 'Descending'}</option>
					</select>
				</label>
			{/if}
			<div class="flex flex-col">
				<span class="sr-only" id="nesting-hint">{hint}</span>
				<label class="{row} min-h-control pointer-coarse:min-h-11" data-tip={hint}>
					Nest child issues
					<input class="size-icon accent-accent" type="checkbox" aria-describedby="nesting-hint" checked={!!display.hierarchy} onchange={(e) => setDisplay(view, { hierarchy: e.currentTarget.checked })} />
				</label>
				{#if display.hierarchy}
					<label class="{row} min-h-control pl-5 pointer-coarse:min-h-11">
						Show issues outside filters
						<input class="size-icon accent-accent" type="checkbox" checked={!!display.outside} onchange={(e) => setDisplay(view, { outside: e.currentTarget.checked })} />
					</label>
				{/if}
			</div>
		</div>
	{/if}
	{#if mode !== 'insights'}
	<div class="flex flex-col gap-2 border-t pt-3">
		<span class="text-small font-medium text-text-muted">Display properties</span>
		<div class="flex flex-wrap gap-1">
			{#each PROPS.filter((p) => mode !== 'timeline' || TIMELINE_PROPS.includes(p)) as p (p)}
				{@const [label, Icon] = properties[p]}
				<button
					class={chip(show.includes(p))}
					aria-pressed={show.includes(p)}
					onclick={() => setDisplay(view, { show: show.includes(p) ? show.filter((x) => x !== p && x !== 'mrs') : [...show.filter((x) => x !== 'mrs'), p] }, show)}><Icon class="size-3.5" />{label}</button
				>
			{/each}
			{#if mode !== 'timeline'}<button class={chip(show.includes('mrs'))} aria-pressed={show.includes('mrs')} onclick={() => setDisplay(view, { mrs: !show.includes('mrs') })}><GitPullRequest class="size-3.5" />Merge requests</button>{/if}
		</div>
	</div>
	{/if}
	<div class="flex items-center justify-between border-t pt-2 text-small text-text-muted md:hidden">
		{#if onmore}<button class="h-control px-2" onclick={onmore}>{count}+ · Load more</button>
		{:else}<span>{count} {count === 1 ? 'issue' : 'issues'}</span>{/if}
		<button class="flex h-control items-center gap-1.5 px-2" onclick={() => { onclose(); onrefresh(); }}><RefreshCw class="size-icon-sm" />Sync</button>
	</div>
	<!-- A regular Jira filter, without adding it to Favorites. -->
	<form class="flex gap-1.5 border-t pt-3" onsubmit={(e) => (e.preventDefault(), onsave(name.trim()))}>
		<input class="h-control min-w-0 flex-1 rounded-md border bg-card px-2 placeholder:text-text-faint" aria-label="Save as view" title="Save this view’s query in Jira. Display options are personal." placeholder="Save as view…" bind:value={name} />
		<button class="h-control rounded-md bg-accent px-3 text-control font-medium text-on-accent disabled:bg-hover disabled:text-text-faint" disabled={saving || !name.trim()}>Save</button>
	</form>
	{#if $displayDrafts[view] || $sharedFilters.has(view)}
		{#if $displayDrafts[view]}
			<SettingsStatus saved="Temporary changes. Choose Save for me to keep them when you leave." />
		{:else if $personalLayouts[view]}
			<SettingsStatus saved="Your saved choices override the defaults for this view." />
			{#if !$teamError}
				<button class="min-h-control rounded-md border px-3 text-small hover:bg-hover" onclick={() => followTeam(view)}>
					{$teamCatalog[view]?.defaults ? 'Reset my settings to shared defaults' : 'Reset my view settings'}
				</button>
			{/if}
		{:else}
			<SettingsStatus saved={$teamCatalog[view]?.defaults
				? 'Following shared defaults. Changes are temporary until you save them.'
				: 'Changes to this view are temporary until you save them.'} />
		{/if}
	{:else if $me?.oauth && view !== 'search'}
		<SettingsStatus saved="Display options sync with your Jira Cloud account, including quick filters for this view." />
	{:else}
		<SettingsStatus saved="Display options sync with your Jira Cloud account for this view." />
	{/if}
</div>
</Popover>
