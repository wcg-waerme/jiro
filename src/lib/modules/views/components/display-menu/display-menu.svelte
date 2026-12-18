<script lang="ts">
	import ChartColumn from '@lucide/svelte/icons/chart-column';
	import ChartGantt from '@lucide/svelte/icons/chart-gantt';
	import Columns3 from '@lucide/svelte/icons/columns-3';
	import List from '@lucide/svelte/icons/list';
	import { type Grouping, type Ordering } from '#lib/modules/issue/model/grouping.ts';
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
	// a mode is a tile, its icon over its name: four names in a row do not fit beside their icons
	const seg = 'flex flex-col items-center gap-1 rounded-md py-2 text-small';
	const row = 'flex items-center justify-between gap-2 text-text-muted';
	// both selects as wide as each other
	const sel = 'h-control w-40 max-md:w-48 rounded-md border bg-card pl-2 text-text hover:bg-hover';
	const chip = (on: boolean) => `h-chip rounded-md border px-2.5 text-control ${on ? 'border-transparent bg-accent-tint text-text' : 'text-text-muted hover:bg-hover hover:text-text'}`;
	let name = $state('');
</script>

<Popover {anchor} {owner} label="Display" class="w-80 gap-3 p-3" {onclose}>
<!-- display: contents in the popup, whose box lays the parts out; a column of its own in the sheet -->
<div class="contents max-md:flex max-md:flex-col max-md:gap-4 max-md:px-2">
	<div class="grid grid-cols-4 gap-0.5 rounded-lg bg-column p-0.5">
		{#each [{ m: 'list', label: 'List', Icon: List }, { m: 'board', label: 'Board', Icon: Columns3 }, { m: 'insights', label: 'Insights', Icon: ChartColumn }, { m: 'timeline', label: 'Timeline', Icon: ChartGantt }] as const as { m, label, Icon } (m)}
			<button class="{seg} {mode === m ? 'bg-selected text-text' : 'text-text-muted hover:bg-hover hover:text-text'}" aria-pressed={mode === m} title="{label} (G {m[0].toUpperCase()})" onclick={() => setDisplay(view, { mode: m })}><Icon class="size-icon" />{label}</button>
		{/each}
	</div>
	{#if mode === 'list' || mode === 'timeline'}
		<label class={row}>
			Grouping
			<select class={sel} value={display.group ?? group} onchange={(e) => setDisplay(view, { group: e.currentTarget.value as Grouping })}>
				<option value="cat">Status category</option>
				<option value="status">Status</option>
				<option value="assignee">Assignee</option>
				<option value="type">Type</option>
				<option value="priority">Priority</option>
				<option value="sprint">Sprint</option>
				<option value="none">No grouping</option>
			</select>
		</label>
	{/if}
	<label class={row}>
		Ordering
		<select class={sel} value={display.order ?? 'jira'} onchange={(e) => setDisplay(view, { order: e.currentTarget.value as Ordering })}>
			<option value="jira">As Jira orders</option>
			<option value="updated">Last updated</option>
			<option value="created">Last created</option>
			<option value="key">Key</option>
			<option value="priority">Priority</option>
			<option value="status">Status</option>
			<option value="assignee">Assignee</option>
			<option value="type">Type</option>
			<option value="summary">Title</option>
		</select>
	</label>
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
	<!-- this view with its filter and display, as a favourite Jira filter under Filters -->
	<form class="flex gap-1.5 border-t pt-3" onsubmit={(e) => (e.preventDefault(), onsave(name.trim()))}>
		<input class="h-control min-w-0 flex-1 rounded-md border bg-card px-2 placeholder:text-text-faint" placeholder="Save as filter…" bind:value={name} />
		<button class="h-control rounded-md bg-accent px-3 text-control font-medium text-on-accent disabled:bg-hover disabled:text-text-faint" disabled={!name.trim()}>Save</button>
	</form>
</div>
</Popover>
