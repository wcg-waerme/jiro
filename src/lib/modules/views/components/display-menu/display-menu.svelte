<script lang="ts">
	import ChartColumn from '@lucide/svelte/icons/chart-column';
	import ChartGantt from '@lucide/svelte/icons/chart-gantt';
	import Columns3 from '@lucide/svelte/icons/columns-3';
	import List from '@lucide/svelte/icons/list';
	import { GROUPS, ORDERS, defaultDirection, type Direction, type Grouping, type Ordering } from '#lib/modules/issue/model/grouping.ts';
	import { displays, PROPS, setDisplay, shownProps, TIMELINE_PROPS, type Mode } from '#lib/modules/views/model/display.model.ts';
	import type { Box } from '#lib/shared/helpers/ui.ts';
	import { Popover } from '#lib/shared/components/popover/index.ts';

	// Display: list or board, grouping, ordering, the properties a row shows; and saving the view as it is now
	let {
		anchor,
		owner,
		view,
		mode,
		group,
		onsave,
		onclose
	}: { anchor: Box; owner: Element; /** The view's id. */ view: string; mode: Mode; /** The view's grouping when its Display has none. */ group: Grouping; /** Save as a view of this name. */ onsave: (name: string) => void; onclose: () => void } = $props();

	const display = $derived($displays[view] ?? {});
	const show = $derived(shownProps(display));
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
	const chip = (on: boolean) => `h-chip rounded-md border px-2.5 text-control ${on ? 'border-transparent bg-accent-tint text-text' : 'text-text-muted hover:bg-hover hover:text-text'}`;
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
			<label class="{row} min-h-control pointer-coarse:min-h-11">
				Show hierarchy
				<input class="size-icon accent-accent" type="checkbox" checked={!!display.hierarchy} onchange={(e) => setDisplay(view, { hierarchy: e.currentTarget.checked })} />
			</label>
			{#if display.hierarchy && primary !== 'none'}
				<p class="text-small text-text-muted">{mode === 'board' ? 'Parents and children stay in their Jira columns.' : 'Children nest within groups. Choose No grouping for the full tree.'}</p>
			{/if}
			<p class="text-small text-text-muted">Layout for this session. Jira saves the filter query.</p>
		</div>
	{/if}
	<div class="flex flex-col gap-2 border-t pt-3">
		<span class="text-text-muted">Properties</span>
		<div class="flex flex-wrap gap-1">
			{#each PROPS.filter((p) => mode !== 'timeline' || TIMELINE_PROPS.includes(p)) as p (p)}
				<button
					class="{chip(show.includes(p))} capitalize"
					aria-pressed={show.includes(p)}
					onclick={() => setDisplay(view, { show: show.includes(p) ? show.filter((x) => x !== p && x !== 'mrs') : [...show.filter((x) => x !== 'mrs'), p] })}>{p}</button
				>
			{/each}
			{#if mode !== 'timeline'}<button class={chip(show.includes('mrs'))} aria-pressed={show.includes('mrs')} onclick={() => setDisplay(view, { mrs: !show.includes('mrs') })}>Merge requests</button>{/if}
		</div>
	</div>
	<!-- Save a favourite Jira filter under Filters. -->
	<form class="flex gap-1.5 border-t pt-3" onsubmit={(e) => (e.preventDefault(), onsave(name.trim()))}>
		<input class="h-control min-w-0 flex-1 rounded-md border bg-card px-2 placeholder:text-text-faint" placeholder="Save as filter…" bind:value={name} />
		<button class="h-control rounded-md bg-accent px-3 text-control font-medium text-on-accent disabled:bg-hover disabled:text-text-faint" disabled={!name.trim()}>Save</button>
	</form>
</div>
</Popover>
