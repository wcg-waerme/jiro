<script lang="ts">
	import { flushSync, tick, untrack } from 'svelte';
	import Filter from '@lucide/svelte/icons/list-filter';
	import Search from '@lucide/svelte/icons/search';
	import SlidersHorizontal from '@lucide/svelte/icons/sliders-horizontal';
	import X from '@lucide/svelte/icons/x';
	import { Popover } from '#lib/shared/components/popover/index.ts';
	import type { PlanningOptions, PlanningState } from '#lib/shared/jira/planning-directory.ts';
	import { columns, reset, scopes, statusLabel, statusOf, titles, type Change, type Sort } from './display.ts';

	let { state: page, options, change, count }: {
		state: PlanningState;
		options: PlanningOptions;
		change: Change;
		count: number;
	} = $props();

	const name = $derived(page.detail ? 'Issues' : titles[page.kind]);
	const opposite = $derived(page.kind === 'goal' ? 'Project' : 'Goal');
	const statuses = $derived([...new Set((page.detail ? page.rows : page.items).map(statusOf).filter((s): s is string => !!s))].sort());
	const shared = $derived(new Set(page.rows.flatMap(row => row.links.map(link => link.id))));
	const related = $derived(page.related.filter(item => shared.has(item.id)));
	const sorts = $derived<Sort[]>(page.detail ? ['name', 'status'] : page.native ? ['name', 'status', 'date', 'issues'] : ['name', 'issues']);
	const filters = $derived(Number(!!options.status) + Number(!!options.related) + Number(!!options.openIssues) + Number(!!options.scope));
	const icon = 'flex min-h-control min-w-control shrink-0 items-center justify-center gap-1 rounded-md hover:bg-hover pointer-coarse:min-h-11 pointer-coarse:min-w-11';
	const label = 'flex min-h-control items-center justify-between gap-2 pointer-coarse:min-h-11';
	const select = 'min-h-control min-w-0 max-w-[65%] truncate rounded-md border pl-2 hover:bg-hover pointer-coarse:min-h-11';

	let menu = $state<{ title: 'Filter' | 'Display'; owner: HTMLButtonElement; anchor: DOMRect }>();
	let finding = $state(untrack(() => !!options.query));
	let search = $state<HTMLButtonElement>();
	let input = $state<HTMLInputElement>();
	let panel = $state<HTMLDivElement>();

	function find() {
		flushSync(() => finding = true);
		input?.focus({ preventScroll: true });
	}
	function closeFind() {
		change({ query: '' });
		flushSync(() => finding = false);
		search?.focus({ preventScroll: true });
	}
	async function toggle(owner: HTMLButtonElement, title: 'Filter' | 'Display') {
		menu = menu?.owner === owner ? undefined : { title, owner, anchor: owner.getBoundingClientRect() };
		await tick();
		if (panel && !panel.closest('dialog')) panel.querySelector<HTMLElement>('select,input')?.focus({ preventScroll: true });
	}
	function shortcuts(e: KeyboardEvent) {
		if (e.key === '/' && !e.isComposing && !e.defaultPrevented && !e.altKey && !e.ctrlKey && !e.metaKey &&
			!menu && !document.querySelector('[role=dialog]:not(dialog), dialog[open]') &&
			!(e.target instanceof Element && e.target.closest('input,textarea,select,[contenteditable]'))) {
			e.preventDefault();
			find();
			return;
		}
		if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented) return;
		if (menu) {
			e.preventDefault();
			e.stopPropagation();
			menu.owner.focus({ preventScroll: true });
			menu = undefined;
		} else if (finding && e.target === input) {
			e.preventDefault();
			e.stopPropagation();
			closeFind();
		}
	}
</script>

<svelte:document onkeydown={shortcuts} />

<div class="ml-auto flex shrink-0 items-center gap-0.5 text-small text-text-muted">
	<button class="{icon} {finding ? 'bg-selected text-text' : ''}" aria-expanded={finding} bind:this={search}
		aria-label="Find in {name}" title="Find in {name}" onclick={() => finding ? closeFind() : find()}>
		<Search class="size-icon-sm" />
	</button>
	<button class="{icon} md:px-1.5 {filters ? 'bg-accent-tint text-link' : ''}" aria-label="Filter" title="Filter"
		aria-expanded={menu?.title === 'Filter'} onclick={e => toggle(e.currentTarget, 'Filter')}>
		<Filter class="size-icon-sm" /><span class="hidden md:inline">Filter</span>
		{#if filters}<span class="tabular-nums">{filters}</span>{/if}
	</button>
	<button class="{icon} md:px-1.5" aria-label="Display" title="Display" aria-expanded={menu?.title === 'Display'}
		onclick={e => toggle(e.currentTarget, 'Display')}>
		<SlidersHorizontal class="size-icon-sm" /><span class="hidden md:inline">Display</span>
	</button>
</div>

{#if finding}
	<div class="ring-within flex w-full min-w-0 items-center gap-2 rounded-md border bg-card pl-2 max-md:rounded-full">
		<Search class="size-icon-sm shrink-0 text-text-muted" />
		<input class="h-control min-w-0 flex-1 outline-none placeholder:text-text-faint" type="search" bind:this={input}
			aria-label="Find in {name}" placeholder={page.detail ? 'Summary or key…' : 'Name or key…'}
			value={options.query ?? ''} oninput={e => change({ query: e.currentTarget.value })} />
		<span class="text-small text-text-muted tabular-nums" role="status">{count} found</span>
		<button class={icon} aria-label="Close find" onclick={closeFind}><X class="size-icon-sm" /></button>
	</div>
{/if}

{#if menu}
	<Popover anchor={menu.anchor} owner={menu.owner} label={menu.title} class="w-72" onclose={() => menu = undefined}>
		<div bind:this={panel} class="flex flex-col gap-2 px-3 py-2 md:max-h-[60dvh] md:overflow-y-auto">
			{#if menu.title === 'Filter'}
				{#if !page.detail && (page.native || options.scope)}
					<label class={label}>Show
						<select aria-label="Show" class={select} value={options.scope ?? ''}
							onchange={e => change({ scope: (e.currentTarget.value || undefined) as PlanningOptions['scope'] })}>
							<option value="">All</option>
							{#each Object.entries(scopes) as [id, title] (id)}
								<option value={id} disabled={!page.native}>{title}</option>
							{/each}
						</select>
					</label>
				{/if}
				{#if statuses.length || options.status || page.detail || page.native}
					<label class={label}>Status
						<select aria-label="Status" class={select} value={options.status ?? ''} onchange={e => change({ status: e.currentTarget.value })}>
							<option value="">All statuses</option>
							{#each statuses as status (status)}
								<option value={status}>{page.detail ? status : statusLabel(status)}</option>
							{/each}
						</select>
					</label>
				{/if}
				{#if page.detail}
					{#if related.length || options.related}
						<label class={label}>{opposite}
							<select aria-label={opposite} class={select} value={options.related ?? ''} onchange={e => change({ related: e.currentTarget.value })}>
								<option value="">All {opposite.toLowerCase()}s</option>
								{#each related as item (item.id)}<option value={item.id}>{item.label}</option>{/each}
							</select>
						</label>
					{/if}
				{:else}
					<label class={label}>Has open issues
						<input type="checkbox" class="size-icon accent-accent" checked={!!options.openIssues} onchange={e => change({ openIssues: e.currentTarget.checked })} />
					</label>
				{/if}
				<button class="min-h-control rounded-md text-left text-link hover:bg-hover pointer-coarse:min-h-11"
					onclick={() => change(reset)}>Clear filters</button>
			{:else}
				<label class={label}>Order by
					<select aria-label="Order by" class={select} value={options.sort ?? 'name'} onchange={e => change({ sort: e.currentTarget.value as Sort })}>
						{#each sorts as sort (sort)}
							<option value={sort}>{page.detail && sort === 'name' ? 'Summary' : columns[sort]}</option>
						{/each}
					</select>
				</label>
				<label class={label}>Descending
					<input type="checkbox" class="size-icon accent-accent" checked={!!options.desc} onchange={e => change({ desc: e.currentTarget.checked })} />
				</label>
				{#if statuses.length || options.group}
					<label class={label}>Group by status
						<input type="checkbox" class="size-icon accent-accent" checked={!!options.group} onchange={e => change({ group: e.currentTarget.checked })} />
					</label>
				{/if}
			{/if}
		</div>
	</Popover>
{/if}
