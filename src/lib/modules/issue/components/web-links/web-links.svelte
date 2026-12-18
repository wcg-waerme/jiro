<script lang="ts">
	import ExternalLink from '@lucide/svelte/icons/external-link';
	import Plus from '@lucide/svelte/icons/plus';
	import PenLine from '@lucide/svelte/icons/pen-line';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import { tick } from 'svelte';
	import type { Issue } from '#lib/shared/jira/api.ts';
	import { destination, webLinks, writeLink, removeLink, type WebLink } from '#lib/modules/issue/model/web-links.ts';

	let { issue, onerror }: { issue: Issue; onerror: (e: unknown) => void } = $props();
	let links = $state.raw<WebLink[]>([]);
	let edit = $state.raw<WebLink | 'new' | null>(null);
	let field = $state<HTMLInputElement>();
	let url = $state(''), title = $state(''), busy = $state(false), unavailable = $state(false);
	let error = $state('');
	let revision = 0;
	async function refresh(key: string) {
		const id = ++revision;
		try {
			const rows = await webLinks(key);
			if (revision === id) { links = rows; unavailable = false; }
		} catch {
			if (revision === id) unavailable = true;
		}
	}
	$effect(() => {
		const key = issue.key;
		edit = null;
		links = [];
		unavailable = false;
		void refresh(key);
		const reload = () => refresh(key);
		window.addEventListener('focus', reload);
		window.addEventListener('online', reload);
		return () => { revision++; window.removeEventListener('focus', reload); window.removeEventListener('online', reload); };
	});
	function start(target: WebLink | 'new') {
		edit = target;
		url = target === 'new' ? '' : target.url;
		title = target === 'new' ? '' : target.title;
		error = '';
		tick().then(() => field?.focus());
	}
	async function change(link?: WebLink) {
		if (busy || (link && !confirm('Remove “' + link.title + '” from ' + issue.key + '?'))) return;
		const key = issue.key;
		error = '';
		busy = true;
		try {
			if (link) await removeLink(key, link);
			else if (edit) await writeLink(key, url, title, edit === 'new' ? undefined : edit);
			if (key === issue.key) edit = null;
		} catch (e) {
			if (link || key !== issue.key) onerror(e);
			else error = (e as Error).message;
		} finally {
			if (key === issue.key) await refresh(key);
			busy = false;
		}
	}
	function cancel(e: KeyboardEvent) {
		if (e.key !== 'Escape') return;
		e.stopPropagation();
		if (!busy) edit = null;
	}
	const action = 'grid size-7 shrink-0 place-items-center rounded-md text-text-faint hover:bg-hover hover:text-text pointer-coarse:size-11';
</script>

<section class="flex min-w-0 flex-col gap-1" aria-label="Web links">
	{#if links.length}
		<h2 class="flex items-center text-small font-medium text-text-muted">
			Web links
			<button class="{action} ml-auto" aria-label="Add web link" disabled={busy || !!edit} onclick={() => start('new')}><Plus class="size-icon-sm" /></button>
		</h2>
		{#each links as link (link.id)}
			{@const dest = destination(link.url)}
			<div class="group/link flex min-w-0 items-center gap-1">
				{#if dest}
					<a href={dest.href} target="_blank" rel="noopener noreferrer" title={link.url} class="flex min-w-0 flex-1 items-center gap-2 rounded-md py-1 hover:text-link pointer-coarse:min-h-11">
						<ExternalLink class="size-icon-sm shrink-0 text-text-faint" />
						<span class="min-w-0 truncate">{link.title}</span>
						<span class="max-w-[35%] truncate text-small text-text-faint">{dest.host}</span>
					</a>
				{:else}
					<span class="min-w-0 flex-1 truncate text-text-muted">{link.title} · Unsupported URL</span>
				{/if}
				{#if !link.managed && !edit}
					<div class="flex opacity-0 group-hover/link:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
						<button class={action} aria-label="Edit web link {link.title}" disabled={busy} onclick={() => start(link)}><PenLine class="size-icon-sm" /></button>
						<button class={action} aria-label="Remove web link {link.title}" disabled={busy} onclick={() => change(link)}><Trash2 class="size-icon-sm" /></button>
					</div>
				{/if}
			</div>
		{/each}
	{:else if !edit}
		<button class="-ml-2 flex h-control items-center gap-1.5 self-start rounded-md px-2 text-control text-text-faint hover:bg-hover hover:text-text pointer-coarse:min-h-11" disabled={busy} onclick={() => start('new')}>
			<ExternalLink class="size-icon-sm" />Add web link
		</button>
	{/if}
	{#if unavailable}
		<p class="text-small text-text-faint">Links couldn’t be loaded. <button class="text-link" disabled={busy} onclick={() => refresh(issue.key)}>Retry</button></p>
	{/if}
	{#if edit}
		<form class="flex min-w-0 flex-col gap-2 rounded-lg border p-2" onsubmit={(e) => { e.preventDefault(); void change(); }}>
			<input class="h-control min-w-0 rounded-md border bg-card px-2 pointer-coarse:min-h-11" aria-label="Web link URL" type="url" onkeydown={cancel} required placeholder="https://…" bind:value={url} bind:this={field} disabled={busy} />
			<input class="h-control min-w-0 rounded-md border bg-card px-2 pointer-coarse:min-h-11" aria-label="Web link title" onkeydown={cancel} placeholder="Title (optional)" bind:value={title} disabled={busy} />
			{#if error}<p role="alert" class="text-small text-warning">{error}</p>{/if}
			<div class="flex justify-end gap-2">
				<button type="button" class="h-control rounded-md px-3 hover:bg-hover pointer-coarse:min-h-11" disabled={busy} onclick={() => edit = null}>Cancel</button>
				<button class="h-control rounded-md bg-accent px-3 text-on-accent disabled:opacity-50 pointer-coarse:min-h-11" disabled={busy || !url.trim()}>{edit === 'new' ? 'Add link' : 'Save link'}</button>
			</div>
		</form>
	{/if}
</section>
