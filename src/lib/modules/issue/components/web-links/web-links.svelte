<script lang="ts">
	import BookOpen from '@lucide/svelte/icons/book-open';
	import ExternalLink from '@lucide/svelte/icons/external-link';
	import PenLine from '@lucide/svelte/icons/pen-line';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import { tick } from 'svelte';
	import { JiraError, type Issue } from '#lib/shared/jira/api.ts';
	import { features, me } from '#lib/modules/session/model/index.ts';
	import { confluencePageId, readerTarget } from '#lib/shared/jira/confluence.ts';
	import Picker from '#lib/modules/views/components/library/picker.svelte';
	import { openDocument } from '#lib/modules/views/model/library-navigation.ts';
	import { documentPath } from '#lib/modules/views/model/documents.model.ts';
	import Preview from './preview.svelte';
	import { open } from '#lib/modules/issue/model/index.ts';
	import RelatedSection from '#lib/modules/issue/components/issue-detail/related-section.svelte';
	import { destination, webLinks, writeLink, removeLink, type WebLink } from '#lib/modules/issue/model/web-links.ts';

	let { issue, onerror }: { issue: Issue; onerror: (e: unknown) => void } = $props();
	let links = $state.raw<WebLink[]>([]);
	let edit = $state.raw<WebLink | 'new' | null>(null);
	let field = $state<HTMLInputElement>();
	let url = $state(''), title = $state(''), busy = $state(false), unavailable = $state(false);
	let error = $state('');
	const issueKey = $derived(issue.key);
	let refreshing = $state(false), denied = $state(false);
	let preview = $state.raw<{ link: WebLink; id: string; owner: HTMLButtonElement }>();
	const site = $derived($features.confluence && $me?.oauth && $me.sessionId ? $me.site : undefined);
	let revision = 0;
	let picking = $state(false);
	async function refresh(key: string) {
		const id = ++revision;
		refreshing = true;
		try {
			const rows = await webLinks(key);
			if (revision === id) { links = rows; unavailable = false; }
		} catch (e) {
			if (revision === id) {
				unavailable = true;
				denied = e instanceof JiraError && [401, 403, 404].includes(e.status);
			}
		} finally {
			if (revision === id) refreshing = false;
		}
	}
	function recover() {
		if (unavailable && !denied && !refreshing && !busy && !document.hidden && navigator.onLine) void refresh(issueKey);
	}
	$effect(() => {
		// A refreshed issue with the same key must not discard an unfinished link.
		edit = null;
		preview = undefined;
		picking = false;
		links = [];
		unavailable = false;
		void refresh(issueKey);
		return () => { revision++; };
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

<svelte:window onfocus={recover} ononline={recover} />
<svelte:document onvisibilitychange={recover} />

<RelatedSection title="Web links" Icon={ExternalLink} count={links.length} action="Add web link" disabled={busy || !!edit} onadd={() => start('new')}>
	{#if links.length}
		{#each links as link (link.id)}
			{@const dest = destination(link.url)}
			{@const id = site && confluencePageId(dest, site)}
			<div class="group/link flex min-w-0 items-center gap-1">
				{#if dest}
					<a href={dest.href} target="_blank"
						onclick={e => {
							if (id && site && readerTarget(dest, site) && !unavailable && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
								e.preventDefault();
								void openDocument(id);
							}
						}} rel="noopener noreferrer" title={link.url} class="flex min-w-0 flex-1 items-center gap-2 rounded-md py-1 hover:text-link pointer-coarse:min-h-11">
						{#if id}<BookOpen class="size-icon-sm shrink-0 text-text-faint" />{:else}<ExternalLink class="size-icon-sm shrink-0 text-text-faint" />{/if}
						<span class="min-w-0 truncate">{link.title}</span>
						<span class="max-w-[35%] truncate text-small text-text-faint">{id ? 'Document' : dest.host}</span>
					</a>
				{:else}
					<span class="min-w-0 flex-1 truncate text-text-muted">{link.title} · Unsupported URL</span>
				{/if}
				{#if id && !edit && !unavailable}
					<button class={action} aria-haspopup="dialog" disabled={busy} title="Preview in Jiro"
						aria-label="Preview document {link.title}" onclick={e => preview = { id, link, owner: e.currentTarget }}>
						<BookOpen class="size-icon-sm" />
					</button>
				{/if}
				{#if !link.managed && !edit}
					<div class="flex opacity-0 group-hover/link:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
						<button class={action} aria-label="Edit web link {link.title}" disabled={busy} onclick={() => start(link)}><PenLine class="size-icon-sm" /></button>
						<button class={action} aria-label="Remove web link {link.title}" disabled={busy} onclick={() => change(link)}><Trash2 class="size-icon-sm" /></button>
					</div>
				{/if}
			</div>
		{/each}
	{/if}
	{#if unavailable}
		<p class="flex flex-wrap items-center gap-1 text-small text-text-muted" role="status">
			{denied ? 'Web links are unavailable for this issue.' : 'Links couldn’t be loaded.'}
			<button class="min-h-control rounded-md px-2 text-link hover:bg-hover pointer-coarse:min-h-11" disabled={busy || refreshing} onclick={() => { void refresh(issueKey); void open(issueKey); }}>Retry</button>
		</p>
	{/if}
	{#if site && $features.issueWrites && !edit && !unavailable}
		<button class="flex min-h-control items-center gap-1.5 rounded-md px-1 text-small text-text-muted hover:text-text pointer-coarse:min-h-11"
			aria-haspopup="dialog" disabled={busy || refreshing} onclick={() => picking = true}>
			<BookOpen class="size-icon-sm" />Link document
		</button>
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
</RelatedSection>

{#if site && $features.issueWrites && picking && !unavailable}
	<Picker kind="documents" title="Link document" note="The link and its label will be visible on this issue. Document access stays unchanged."
		onclose={() => picking = false} onpick={entry => {
			if (!site || !('title' in entry)) return;
			picking = false;
			start('new');
			url = documentPath(site, entry.id);
			title = 'Document';
		}} />
{/if}
{#if preview && site && !unavailable && links.includes(preview.link)}
	<Preview id={preview.id} owner={preview.owner} onclose={() => preview = undefined} />
{/if}
