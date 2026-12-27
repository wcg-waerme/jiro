<script lang="ts">
	import { onMount, tick } from 'svelte';
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';
	import Boxes from '@lucide/svelte/icons/boxes';
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import X from '@lucide/svelte/icons/x';
	import type { Asset, AssetRef, AssetsPage } from '#lib/shared/jira/assets.ts';
	import { me, offline } from '#lib/modules/session/model/index.ts';
	import { assetDialog, assetReader } from '#lib/modules/views/model/assets.model.ts';

	let { initial }: { initial?: AssetRef } = $props();
	const reader = assetReader();
	let dialog: HTMLDialogElement;
	let input = $state<HTMLInputElement>();
	let back = $state<HTMLButtonElement>();
	let query = $state('');
	let results = $state.raw<AssetsPage>();
	let detail = $state.raw<Asset>();
	let selected = $state<string>();
	let error = $state('');
	let busy = $state(false);
	let pending: AbortController | undefined;
	const control = 'grid size-control shrink-0 place-items-center rounded-md text-text-muted hover:bg-hover pointer-coarse:size-11';
	const date = (time: string) => new Date(time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

	onMount(() => {
		dialog.showModal();
		if (initial) void load(initial);
		else input?.focus();
		const stop = me.listen(() => { if (!reader.current()) dialog.close(); });
		return () => {
			stop();
			pending?.abort();
			assetDialog.set(null);
		};
	});

	function clear() {
		pending?.abort();
		busy = false;
		error = '';
		detail = undefined;
		selected = undefined;
	}

	async function returnToSearch() {
		const id = selected;
		clear();
		await tick();
		(dialog.querySelector<HTMLButtonElement>('[data-asset="' + id + '"]') ?? input)?.focus();
	}

	async function load(link?: { id: string; workspaceId?: string }, startAt = 0) {
		clear();
		if (!link && !startAt) results = undefined;
		selected = link?.id;
		busy = true;
		const { signal } = pending = new AbortController();
		try {
			const page = await reader.read(link ?? { query: query.trim(), startAt }, signal);
			if (signal.aborted) return;
			if (link) {
				detail = page.items[0];
			} else {
				const items = new Map((results?.items ?? []).map(item => [item.id, item]));
				for (const item of page.items) items.set(item.id, item);
				results = { items: [...items.values()], next: page.next };
			}
		} catch (status) {
			if (signal.aborted) return;
			if (status === 401 || !reader.current()) return dialog.close();
			if (status === 403 || status === 404 || status === 428) results = undefined;
			error = status === 400 ? 'Use a name or key without special query characters.'
				: status === 403 ? 'You don’t have access to these assets.'
				: status === 404 ? 'This asset or workspace is unavailable.'
				: status === 428 ? 'Renew Atlassian access to browse Assets.'
				: status === 429 ? 'Too many requests. Try again later.'
				: 'Couldn’t load Assets. Try again.';
		} finally {
			if (!signal.aborted) busy = false;
		}
	}

	function submit(event: SubmitEvent) {
		event.preventDefault();
		if (busy || query.trim().length < 2) return;
		input?.blur();
		void load();
	}
</script>

<svelte:document onvisibilitychange={() => { if (document.hidden) dialog.close(); }} />
<svelte:window onoffline={() => dialog.close()} onpagehide={() => dialog.close()} />

<dialog bind:this={dialog} aria-label="Assets" onclose={() => assetDialog.set(null)}
	onclick={(event) => { if (event.target === dialog) dialog.close(); }}
	class="mx-auto w-128 flex-col overflow-hidden rounded-xl border bg-card p-0 text-text shadow-2xl backdrop:bg-black/30 open:flex">
	<header class="flex shrink-0 items-center gap-2 border-b py-1 pr-1 pl-3">
		{#if selected}
			<button class={control} bind:this={back} aria-label="Back to asset search" onclick={returnToSearch}><ArrowLeft class="size-icon" /></button>
		{:else}
			<Boxes class="size-icon text-text-muted" />
		{/if}
		<h2 class="flex-1 font-medium">Assets</h2>
		<button class={control} aria-label="Close Assets" onclick={() => dialog.close()}><X class="size-icon" /></button>
	</header>
	{#if !selected}
		<form class="flex shrink-0 items-center gap-2 p-3" onsubmit={submit}>
			<input bind:this={input} bind:value={query} type="search" aria-label="Asset name or key" placeholder="Name or exact key"
				class="h-control min-w-0 flex-1 rounded-md border bg-surface px-2 text-control pointer-coarse:min-h-11"
				autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="100" minlength="2" required
				onkeydown={event => {
					if (event.key === 'Escape' && !event.isComposing) {
						event.preventDefault();
						dialog.close();
					}
				}}
				oninput={() => { clear(); results = undefined; }} />
			<button class="min-h-control rounded-md bg-accent px-3 text-on-accent disabled:opacity-50 pointer-coarse:min-h-11"
				disabled={busy || $offline || query.trim().length < 2}>Search</button>
		</form>
	{/if}
	<div class="min-h-0 overflow-y-auto overscroll-contain px-2 pb-2" aria-busy={busy}>
		{#if detail}
			<article class="space-y-3 break-words p-2">
				<h3 class="text-title font-medium">{detail.label}</h3>
				<dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-small [&>dt]:text-text-muted">
					<dt>Key</dt><dd>{detail.key}</dd>
					<dt>Type</dt><dd>{detail.type}</dd>
					<dt>Schema ID</dt><dd>{detail.schemaId}</dd>
					{#if detail.created}<dt>Created</dt><dd>{date(detail.created)}</dd>{/if}
					{#if detail.updated}<dt>Updated</dt><dd>{date(detail.updated)}</dd>{/if}
				</dl>
			</article>
		{:else if !selected && results}
			{#each results.items as item (item.id)}
				<button class="flex min-h-11 w-full items-center gap-2 rounded-md p-2 text-left hover:bg-hover" data-asset={item.id}
					onclick={() => { void load({ id: item.id }); void tick().then(() => back?.focus()); }}>
					<span class="min-w-0 flex-1">
						<span class="block truncate">{item.label}</span>
						<span class="block truncate text-small text-text-muted">{item.key} · {item.type}</span>
					</span>
					<ChevronRight class="size-icon-sm shrink-0 text-text-muted" />
				</button>
			{:else}
				<p class="p-2 text-small text-text-muted" role="status">No matching assets.</p>
			{/each}
			{#if results.next !== undefined}
				<button class="min-h-control w-full rounded-md text-link hover:bg-hover pointer-coarse:min-h-11"
					disabled={busy || $offline} onclick={() => load(undefined, results?.next)}>Load more</button>
			{/if}
		{/if}
		{#if error || $offline}
			<p class="p-2 text-small text-danger" role="alert">{$offline ? 'Connect to Jira to browse Assets.' : error}</p>
		{:else if busy}
			<p class="p-2 text-small text-text-muted" role="status">Loading assets…</p>
		{:else if !selected && !results}
			<p class="px-1 pb-1 text-small text-text-muted">Enter at least two characters to search by name or exact key.</p>
		{/if}
	</div>
</dialog>

<style>
	dialog {
		inset: var(--action-inset-top) var(--action-inset-right) auto var(--safe-area-left);
		margin-top: min(8dvh, 3rem);
		max-width: calc(100vw - var(--safe-area-left) - var(--action-inset-right) - 1rem);
		max-height: calc(90dvh - var(--action-inset-top) - var(--safe-area-bottom));
	}
</style>
