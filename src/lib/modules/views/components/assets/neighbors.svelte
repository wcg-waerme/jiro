<script lang="ts">
	import { untrack } from 'svelte';
	import ArrowDownLeft from '@lucide/svelte/icons/arrow-down-left';
	import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
	import Box from '@lucide/svelte/icons/box';
	import ChevronLeft from '@lucide/svelte/icons/chevron-left';
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import Network from '@lucide/svelte/icons/network';
	import { features, me, offline } from '#lib/modules/session/model/index.ts';
	import { assetReader } from '#lib/modules/views/model/assets.model.ts';
	import type { Asset, AssetDirection, AssetsPage } from '#lib/shared/jira/assets.ts';

	let { item, open, ondenied }: { ondenied: (status: number) => void; item: Asset; open: (asset: Asset) => void } = $props();

	type Lane = {
		offsets: number[];
		index: number;
		page?: AssetsPage;
		error?: string;
	};
	const count = 5;
	const empty = (): Lane => ({ offsets: [0], index: 0 });
	const reader = assetReader();
	let lanes = $state<Record<AssetDirection, Lane>>({ inbound: empty(), outbound: empty() });
	let refresh = $state(0);
	let denied = $state(false);
	let controller: AbortController;
	const control = 'grid size-control place-items-center rounded text-text-muted enabled:hover:bg-hover disabled:opacity-30 pointer-coarse:size-11';

	$effect(() => {
		const anchor = item;
		const available = $me?.oauth && $features.assets && !$offline && reader.current();
		refresh;
		denied = false;
		lanes = { inbound: empty(), outbound: empty() };
		const task = controller = new AbortController();
		if (available) untrack(() => {
			void load(anchor, 'inbound');
			void load(anchor, 'outbound');
		});
		return () => task.abort();
	});

	async function load(anchor: Asset, direction: AssetDirection, backwards = false) {
		const { signal } = controller;
		const lane = lanes[direction];
		const startAt = lane.offsets.at(-1)!;
		lane.error = undefined;
		lane.page = undefined;
		try {
			const page = await reader.read({ anchor: anchor.id, workspaceId: anchor.workspaceId, direction, startAt }, signal);
			if (signal.aborted || !reader.current()) return;
			lane.index = backwards ? Math.max(0, Math.floor((page.items.length - 1) / count) * count) : 0;
			lane.page = page;
		} catch (error) {
			if (signal.aborted || !reader.current()) return;
			if (error === 401 || error === 403 || error === 404 || error === 428) {
				controller.abort();
				lanes = { inbound: empty(), outbound: empty() };
				denied = true;
				ondenied(error);
			} else lane.error = error === 429 ? 'Try again later.' : 'Unable to load references.';
		}
	}

	// Show a few objects per side. Fetch another provider page only at its boundary.
	function move(direction: AssetDirection, backwards: boolean) {
		const lane = lanes[direction];
		if (!lane.page || !reader.current()) return;
		const index = lane.index + (backwards ? -count : count);
		if (index >= 0 && index < lane.page.items.length) {
			lane.index = index;
			return;
		}
		if (backwards && lane.offsets.length > 1) lane.offsets.pop();
		else if (!backwards && lane.page.next !== undefined) lane.offsets.push(lane.page.next);
		else return;
		void load(item, direction, backwards);
	}
</script>

{#snippet label(entry: Asset)}
	<span class="block truncate text-ui font-medium">{entry.label}</span>
	<span class="block truncate text-small text-text-muted">{entry.key} · {entry.type}</span>
{/snippet}

{#snippet side(direction: AssetDirection)}
	{@const lane = lanes[direction]}
	{@const source = direction === 'inbound'}
	{@const title = source ? 'Referenced by' : 'References'}
	{@const items = lane.page?.items.slice(lane.index, lane.index + count) ?? []}
	{@const center = items.length * 50}
	{@const previous = lane.offsets.length > 1 || lane.index > 0}
	{@const next = lane.page && (lane.page.next !== undefined || lane.index + count < lane.page.items.length)}
	<section class="flex min-w-0 flex-col" aria-label={title}>
		<header class="flex min-h-control items-center gap-1 text-small text-text-muted pointer-coarse:min-h-11">
			{#if source}<ArrowDownLeft class="size-icon-sm shrink-0" />{:else}<ArrowUpRight class="size-icon-sm shrink-0" />{/if}
			<h3 class="mr-auto truncate font-medium">{title}</h3>
			{#if previous || next}
				<button class={control} disabled={!previous || !lane.page} aria-label="Previous {direction} objects" onclick={() => move(direction, true)}>
					<ChevronLeft class="size-icon-sm" />
				</button>
				<button class={control} disabled={!next} aria-label="Next {direction} objects" onclick={() => move(direction, false)}>
					<ChevronRight class="size-icon-sm" />
				</button>
			{/if}
		</header>
		<div class="flex flex-1 items-center">
			{#if lane.error}
				<div role="status" class="text-small text-text-muted">
					{lane.error}
					<button class="min-h-control px-2 text-link hover:underline pointer-coarse:min-h-11" onclick={() => load(item, direction)}>Retry</button>
				</div>
			{:else if !lane.page}
				<span class="text-small text-text-muted" role="status">Loading…</span>
			{:else if !items.length}
				<span class="text-small text-text-muted">None visible</span>
			{:else}
				<div class="relative w-full min-w-0">
					<svg class="edges" class:incoming={source} viewBox="0 0 100 {items.length * 100}" preserveAspectRatio="none"
						fill="none" stroke="currentColor" aria-hidden="true">
						{#each items as _, index}
							{@const y = index * 100 + 50}
							<path vector-effect="non-scaling-stroke"
								d="M0 {source ? y : center} C52 {source ? y : center} 48 {source ? center : y} 98 {source ? center : y}" />
							{#if !source || !index}
								<path vector-effect="non-scaling-stroke" stroke-linecap="round" d="M88 {(source ? center : y) - 6} l10 6 -10 6" />
							{/if}
						{/each}
					</svg>
					{#each items as entry (entry.id)}
						<div class="py-1">
							<button class="block w-full min-w-0 rounded-lg border bg-card px-3 py-1.5 text-left hover:border-link hover:bg-raised-hover focus-visible:border-link pointer-coarse:min-h-11"
								title="{entry.label} · {entry.key} · {entry.type}" onclick={() => { if (reader.current()) open(entry); }}>
								{@render label(entry)}
							</button>
						</div>
					{/each}
					{#if previous || next}
						{@const first = lane.offsets.at(-1)! + lane.index + 1}
						<span class="sr-only" role="status">{title} {first}–{first + items.length - 1}</span>
					{/if}
				</div>
			{/if}
		</div>
	</section>
{/snippet}

<section aria-label="Object relationships" class="@container min-w-0">
	<h2 class="flex items-center gap-2 font-medium"><Network class="size-icon text-text-muted" />Relationships</h2>
	{#if denied}
		<p class="text-small text-text-muted" role="status">
			Relationships unavailable.
			<button class="min-h-control px-2 text-link hover:underline pointer-coarse:min-h-11" onclick={() => refresh++}>Retry</button>
		</p>
	{:else if $offline}
		<p class="my-1 text-small text-text-muted">Go online to explore relationships.</p>
	{:else if !lanes.inbound.page?.items.length && !lanes.outbound.page?.items.length && lanes.inbound.page && lanes.outbound.page && lanes.inbound.offsets.length === 1 && lanes.outbound.offsets.length === 1}
		<p class="my-1 text-small text-text-muted">No visible references</p>
	{:else}
		<div class="diagram mt-1">
			{@render side('inbound')}
			<div class="hidden min-w-0 flex-col justify-center @min-[42rem]:flex">
				<div class="min-h-control pointer-coarse:min-h-11"></div>
				<div class="rounded-lg border border-link bg-card px-3 py-2" title="{item.label} · {item.key} · {item.type}">
					<Box class="mb-1 size-icon text-link" />
					{@render label(item)}
				</div>
			</div>
			{@render side('outbound')}
		</div>
	{/if}
</section>

<style>
	.diagram {
		display: grid;
		gap: 0.5rem;
		grid-template-columns: minmax(0, 1fr);
	}
	.edges {
		display: none;
	}
	@container (min-width: 42rem) {
		.diagram {
			--arm: clamp(2.25rem, 6cqi, 4rem);
			column-gap: var(--arm);
			grid-template-columns: minmax(0, 1fr) minmax(0, 0.9fr) minmax(0, 1fr);
			padding: 0.75rem;
			border: 1px solid var(--border);
			border-radius: 0.75rem;
			background: radial-gradient(circle, var(--border) 0.05rem, transparent 0.06rem) center / 0.875rem 0.875rem var(--column);
		}
		.edges {
			display: block;
			position: absolute;
			top: 0;
			right: 100%;
			width: var(--arm);
			height: 100%;
			color: var(--text-faint);
			pointer-events: none;
		}
		.incoming {
			left: 100%;
		}
	}
</style>
