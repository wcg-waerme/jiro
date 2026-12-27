<script lang="ts">
	import { onMount } from 'svelte';
	import Search from '@lucide/svelte/icons/search';
	import { me, revalidate } from '#lib/modules/session/model/index.ts';
	import { currentCloud, planningRead } from '#lib/modules/views/model/index.ts';
	import type { PlanningItem, PlanningKind } from '#lib/shared/jira/planning-directory.ts';
	import { planningResource } from '#lib/shared/jira/planning-identity.ts';
	import { titles } from './display.ts';

	let { kind, source, linked, choice = $bindable(), disabled }: {
		kind: PlanningKind;
		source: string;
		linked: Set<string>;
		choice?: PlanningItem;
		disabled: boolean;
	} = $props();

	const account = me.get();
	const items = new Map<string, PlanningItem>();
	const cursors = new Set<string>();
	let entries = $state.raw<PlanningItem[]>([]);
	let query = $state('');
	let loading = $state(false);
	let failed = $state(false);
	let next = $state<string>();
	const controller = new AbortController();
	const shown = $derived.by(() => {
		const text = query.trim().toLowerCase();
		return entries.filter(item => !text || item.label.toLowerCase().includes(text) || item.key?.toLowerCase().includes(text));
	});

	onMount(() => {
		void load();
		return () => controller.abort();
	});

	async function load() {
		if (loading || disabled || !account?.sessionId || !currentCloud(account)) return;
		const { signal } = controller;
		loading = true;
		failed = false;
		try {
			const page = await planningRead(account.sessionId, { kind, cursor: next }, signal);
			if (signal.aborted || !currentCloud(account)) return;
			if (page.next && cursors.has(page.next)) throw new Error('Repeated page');
			const site = planningResource.exec(source)?.[1];
			for (const item of page.items) {
				const match = planningResource.exec(item.id);
				if (match && match[1] === site && match[2] === kind && item.kind === kind) items.set(item.id, item);
			}
			entries = [...items.values()];
			next = page.next;
			if (next) cursors.add(next);
		} catch (error) {
			if (signal.aborted || !currentCloud(account)) return;
			entries = [];
			items.clear();
			cursors.clear();
			next = undefined;
			choice = undefined;
			failed = true;
			if (error === 401) void revalidate(true);
		} finally {
			loading = false;
		}
	}
</script>

<div class="ring-within sticky top-0 z-10 flex shrink-0 items-center gap-2 rounded-md border bg-card px-2">
	<Search class="size-icon-sm shrink-0 text-text-muted" />
	<input class="h-control min-w-0 flex-1 text-control outline-none pointer-coarse:min-h-11" type="search" {disabled}
		aria-label="Search {kind}s" placeholder="Search by name or key…" bind:value={query}
		oninput={() => choice = undefined} onkeydown={e => { if (e.key === 'Enter') e.preventDefault(); }} />
</div>
<fieldset class="min-w-0" {disabled}>
	<legend class="sr-only">{titles[kind]}</legend>
	{#each shown as item (item.id)}
		{@const taken = linked.has(item.id)}
		<label class="flex min-h-row items-center gap-2 rounded-md px-2 py-1 hover:bg-hover pointer-coarse:min-h-11 {choice?.id === item.id ? 'bg-selected' : ''}">
			<input type="radio" name="relationship" class="shrink-0 accent-accent" disabled={taken}
				checked={choice?.id === item.id} onchange={() => choice = item} />
			<span class="min-w-0 flex-1 wrap-anywhere">{item.label}</span>
			{#if item.key && item.key !== item.label}<span class="max-w-[30%] truncate text-small text-text-muted">{item.key}</span>{/if}
			{#if taken}<span class="text-small text-text-muted">Already linked</span>{/if}
		</label>
	{:else}
		{#if !loading && !failed}
			<p class="text-small text-text-muted" role="status">No matching {kind}s{next ? ' on these pages' : ''}.</p>
		{/if}
	{/each}
	{#if loading}
		<p class="p-2 text-small text-text-muted" role="status">Loading {kind}s…</p>
	{:else if failed || next}
		{#if failed}<p class="text-small text-danger" role="alert">Couldn’t load {kind}s.</p>{/if}
		<button type="button" class="min-h-control rounded-md px-2 text-small text-link hover:bg-hover pointer-coarse:min-h-11"
			onclick={load}>{failed ? 'Retry' : 'Load more ' + kind + 's'}</button>
	{/if}
</fieldset>
