<script lang="ts">
	import { tick, untrack } from 'svelte';
	import Search from '@lucide/svelte/icons/search';
	import FileText from '@lucide/svelte/icons/file-text';
	import Box from '@lucide/svelte/icons/box';
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import { offline, features, me } from '#lib/modules/session/model/index.ts';
	import { assetReader } from '../../model/assets.model.ts';
	import { documentReader } from '../../model/documents.model.ts';
	import type { Directory, Entry } from '../../model/library-navigation.ts';
	import { problem } from './display.ts';

	let { kind, space, compact, disabled, onpick, query = $bindable(''), depth = $bindable(1), restored }: {
		kind: Directory; space?: string; compact?: boolean; disabled?: boolean;
		onpick: (entry: Entry) => void; query?: string; depth?: number; restored?: () => void;
	} = $props();

	const docs = $derived(kind === 'documents');
	const allowed = $derived(!!$me?.oauth && (docs ? $features.confluence : $features.assets));
	let visible = $state(true);
	let entries = $state.raw<Entry[]>([]);
	let next = $state<string | number>();
	let loading = $state(false);
	let error = $state('');
	let revision = $state(0);
	let immediate = false;
	let pending: AbortController | undefined;
	let input: HTMLInputElement;
	let results: HTMLDivElement;
	const key = (entry: Entry) => 'title' in entry ? entry.id : entry.workspaceId + ':' + entry.id;
	const format = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

	function reset() {
		pending?.abort();
		error = '';
		entries = [];
		next = undefined;
		loading = false;
	}
	function submit() {
		immediate = true;
		revision++;
	}
	function move(event: KeyboardEvent) {
		if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
		const items = [input, ...results.querySelectorAll<HTMLButtonElement>('button:not([disabled])')];
		event.preventDefault();
		event.stopPropagation();
		items[items.indexOf(event.target as HTMLInputElement) + (event.key === 'ArrowDown' ? 1 : -1)]?.focus();
	}
	async function read(term: string, count: number, more = false) {
		pending?.abort();
		const { signal } = pending = new AbortController();
		const items = new Map((more ? entries : []).map(entry => [key(entry), entry]));
		loading = true;
		error = '';
		try {
			for (let n = 0; n < count; n++) {
				const cursor = next;
				const startAt = typeof cursor === 'number' ? cursor : 0;
				const page = docs
					? await documentReader().list(term, space, typeof cursor === 'string' ? cursor : undefined, signal)
					: await assetReader().read(term ? { query: term, startAt } : { browse: true, startAt }, signal);
				if (signal.aborted) return;
				for (const item of page.items) items.set(key(item), item);
				entries = [...items.values()];
				next = page.next === cursor ? undefined : page.next;
				depth = more ? depth + 1 : n + 1;
				if (next === undefined) break;
			}
			if (!more && restored) {
				await tick();
				if (!signal.aborted) restored();
			}
		} catch (status) {
			if (signal.aborted) return;
			entries = [];
			next = undefined;
			error = problem(status, kind);
		} finally {
			if (!signal.aborted) loading = false;
		}
	}
	$effect(() => {
		const term = query.trim();
		const session = $me?.sessionId;
		revision;
		reset();
		if (!session || !visible || !allowed || $offline || (!docs && term.length === 1)) return;
		const delay = term && !immediate ? 240 : 0;
		immediate = false;
		loading = true;
		const count = untrack(() => Math.min(5, depth));
		const timer = setTimeout(() => read(term, count), delay);
		return () => { clearTimeout(timer); pending?.abort(); };
	});
</script>

<svelte:document onvisibilitychange={() => visible = !document.hidden} />
<div role="search" class="sticky top-0 z-[1] mb-2 flex items-center gap-2 rounded-lg border border-border bg-card px-3 focus-within:border-text-muted">
	<Search class="size-icon shrink-0 text-text-muted" />
	<input type="search" bind:this={input} bind:value={query} aria-label={'Search ' + kind} autocomplete="off"
		placeholder={docs ? 'Document title or link…' : 'Object name or key…'} maxlength={docs ? 255 : 100}
		class="h-10 min-w-0 flex-1 bg-transparent outline-none pointer-coarse:h-11 pointer-coarse:text-base"
		oninput={() => depth = 1}
		onkeydown={e => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); submit(); } else move(e); }} />
</div>
<div bind:this={results} role="group" aria-label={docs ? 'Document results' : 'Object results'} aria-busy={loading}>
	{#if $offline || !allowed || error}
		<p class="p-3 text-small text-text-muted" role="alert">
			{$offline ? 'Connect to browse ' + kind + '.' : error || 'Access unavailable.'}
			{#if error && allowed && !$offline}<button class="ml-1 text-link" onclick={submit}>Retry</button>{/if}
		</p>
	{:else if !docs && query.trim().length === 1}
		<p class="p-3 text-small text-text-muted" role="status">Enter at least two characters.</p>
	{:else if visible}
		{#each entries as entry (key(entry))}
			<button class="group flex min-h-11 w-full items-center gap-3 rounded-md px-2 py-2 text-left hover:bg-hover focus-visible:bg-hover disabled:opacity-50"
				{disabled} onclick={() => onpick(entry)} onkeydown={move}>
				{#if 'title' in entry}
					<FileText class="size-icon shrink-0 text-text-muted" />
					<span class="min-w-0 flex-1 truncate">{entry.title}</span>
				{:else}
					<Box class="size-icon shrink-0 text-text-muted" />
					<span class="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3">
						<span class="min-w-0 truncate font-medium">{entry.label}</span>
						<span class="min-w-0 truncate text-small text-text-muted">{entry.key} · {entry.type}</span>
					</span>
				{/if}
				{#if !compact && entry.updated && Number.isFinite(Date.parse(entry.updated))}
					<time class="shrink-0 text-small text-text-muted" datetime={entry.updated}>{format.format(new Date(entry.updated))}</time>
				{/if}
				<ChevronRight class="size-icon-sm shrink-0 text-text-faint" />
			</button>
		{:else}
			{#if !loading}<p class="p-3 text-text-muted" role="status">{docs && query ? 'No matching documents. Try the exact title or paste a page link.' : 'No matching ' + kind + '.'}</p>{/if}
		{/each}
		{#if loading}<p class="p-3 text-small text-text-muted" role="status">Loading {kind}…</p>
		{:else if next !== undefined}
			<button class="min-h-11 w-full rounded-md text-link hover:bg-hover" onclick={() => read(query.trim(), 1, true)} onkeydown={move}>Load more</button>
		{/if}
	{/if}
</div>
