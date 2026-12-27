<script module lang="ts">
	import { me } from '#lib/modules/session/model/index.ts';
	import { sameSession } from '../model/service-request.ts';

	type Position = { query: string; top: number; depth: number };
	const positions = new Map<string, Position>();
	me.listen((_, previous) => { if (!sameSession(previous ?? null)) positions.clear(); });
</script>

<script lang="ts">
	import { page } from '$app/state';
	import { untrack } from 'svelte';
	import Menu from '@lucide/svelte/icons/menu';
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import RefreshCw from '@lucide/svelte/icons/refresh-cw';
	import ExternalLink from '@lucide/svelte/icons/external-link';
	import FileText from '@lucide/svelte/icons/file-text';
	import Box from '@lucide/svelte/icons/box';
	import { features, offline } from '#lib/modules/session/model/index.ts';
	import type { Asset } from '#lib/shared/jira/assets.ts';
	import type { DocumentDetail } from '#lib/shared/jira/confluence.ts';
	import { assetReader } from '#lib/modules/views/model/assets.model.ts';
	import { documentReader, documentPath } from '#lib/modules/views/model/documents.model.ts';
	import { openEntry, openDirectory, openDocument, target, type Directory } from '#lib/modules/views/model/library-navigation.ts';
	import { problem } from '#lib/modules/views/components/library/display.ts';
	import DirectoryList from '#lib/modules/views/components/library/directory-list.svelte';
	import LinkedIssues from '#lib/modules/views/components/assets/linked-issues.svelte';
	import Neighbors from '#lib/modules/views/components/assets/neighbors.svelte';

	let { kind, back, onissue, onmenu }: { kind: Directory; onissue: (key: string) => void; back: () => void; onmenu?: () => void } = $props();
	const docs = $derived(kind === 'documents');
	const title = $derived(docs ? 'Documents' : 'Objects');
	const ref = $derived(target(kind, page.url.hash));
	const root = $derived(!page.url.hash);
	const address = $derived(kind + page.url.hash);
	const session = $derived(JSON.stringify([$me?.site, $me?.user.id, $me?.sessionId]));
	const enabled = $derived($me?.oauth && (docs ? $features.confluence : $features.assets));
	const icon = 'grid size-control shrink-0 place-items-center rounded-md text-text-muted hover:bg-hover hover:text-text pointer-coarse:size-11';
	const link = 'inline-flex min-h-control items-center gap-1 rounded-md px-2 text-small text-text-muted hover:bg-hover hover:text-text pointer-coarse:min-h-11';
	let item = $state.raw<Asset | DocumentDetail>();
	let error = $state('');
	let revision = $state(0);
	let active = $state(!document.hidden && navigator.onLine);
	let query = $state('');
	let depth = $state(1);
	let container = $state<HTMLElement>();
	let restore = $state(0);
	let checking = $state(false);
	let verify: (status: number) => void = () => {};
	export function refresh() { revision++; }

	$effect(() => {
		const route = address;
		session;
		revision;
		error = '';
		item = undefined;
		checking = false;
		if (!active || !enabled || $offline || ref.invalid) return;
		const owner = $me;
		const controller = new AbortController();
		const { signal } = controller;
		const source = ref;
		// A denied reference lookup can mean either a restricted operation or
		// loss of the object itself. Hide both panes until the parent is confirmed.
		verify = async status => {
			if (!source.object || signal.aborted || !sameSession(owner)) return;
			if (status === 401 || status === 428) {
				item = undefined;
				error = problem(status, kind);
				controller.abort();
				checking = false;
				return;
			}
			if (checking) return;
			checking = true;
			try {
				await assetReader().read(source.object, signal);
			} catch (reason) {
				if (!signal.aborted && sameSession(owner)) {
					item = undefined;
					error = problem(reason, kind);
				}
			} finally {
				if (!signal.aborted && sameSession(owner)) checking = false;
			}
		};
		if (source.object || source.doc) {
			untrack(() => container?.scrollTo(0, 0));
			const read = source.object ? assetReader().read(source.object, signal).then(page => page.items[0])
				: documentReader().detail(source.doc!, signal);
			read.then(row => {
				if (!signal.aborted && sameSession(owner)) item = row;
			}).catch(status => {
				if (!signal.aborted && sameSession(owner)) error = problem(status, kind);
			});
			return () => controller.abort();
		}
		const saved = positions.get(route);
		restore = saved?.top ?? 0;
		query = saved?.query ?? '';
		depth = saved?.depth ?? 1;
		return () => {
			if (!sameSession(owner)) return;
			if (positions.size > 20) positions.delete(positions.keys().next().value!);
			positions.set(route, { top: container?.scrollTop ?? 0, depth, query });
		};
	});
	function restored() {
		if (restore) container?.scrollTo(0, restore);
		restore = 0;
	}
</script>

<svelte:document onvisibilitychange={() => active = !document.hidden && navigator.onLine} />
<svelte:window onoffline={() => active = false} ononline={() => active = !document.hidden}
	onpageshow={() => active = !document.hidden && navigator.onLine} onpagehide={() => active = false} />

<header class="flex min-h-11 shrink-0 items-center gap-1 border-b px-2 pb-1 md:px-3">
	{#if onmenu}<button class={icon} aria-label="Menu" onclick={onmenu}><Menu class="size-icon" /></button>{/if}
	<button class={icon} aria-label="Back" onclick={back}><ArrowLeft class="size-icon" /></button>
	{#if root}
		<h1 class="min-w-0 flex-1 truncate px-1 font-semibold">{title}</h1>
	{:else}
		<button class={link} onclick={() => openDirectory(kind)}>{title}</button>
		<ChevronRight class="size-icon-sm shrink-0 text-text-faint" />
		<span class="min-w-0 flex-1 truncate">{ref.space ? 'Space documents' : !checking && item && ('title' in item ? item.title : item.key) || ''}</span>
	{/if}
	<button class={icon} aria-label={'Refresh ' + kind} onclick={refresh}><RefreshCw class="size-icon-sm" /></button>
</header>
<div bind:this={container} data-issue-scroll="library" class="@container min-h-0 flex-1 overflow-y-auto overscroll-contain pb-[calc(var(--page-bottom)+var(--tab-bar))]">
	{#key session + address + ':' + revision}
		{#if checking}<p class="p-3 text-small text-text-muted" role="status">Checking object access…</p>{/if}
		<div hidden={checking} class="mx-auto max-w-4xl px-3 py-3 @min-[40rem]:px-8 @min-[40rem]:py-6">
			{#if $offline || !active}
				<p class="text-text-muted" role="status">Connect to browse {kind}.</p>
			{:else if !enabled || ref.invalid || error}
				<p class="text-text-muted" role="alert">{error || (ref.invalid ? 'This link is invalid.' : title + ' unavailable. Check your Atlassian access.')}</p>
				{#if enabled && error && ref.doc && $me}
					<a class={link} href={documentPath($me.site, ref.doc)} target="_blank" rel="noopener noreferrer">Open original <ExternalLink class="size-icon-sm" /></a>
				{/if}
			{:else if root || ref.space}
				<h2 class="mb-3 px-1 text-small font-medium text-text-muted">{ref.space ? 'Space documents' : docs ? 'Recently updated' : 'Inventory'}</h2>
				<DirectoryList {kind} space={ref.space} bind:query bind:depth {restored} onpick={openEntry} />
			{:else if item}
				{@const row = item}
				{#if 'title' in row}
					<div class="flex flex-wrap items-center gap-1 text-small text-text-muted">
						<FileText class="size-icon" />
						{#if row.parentId}<button class={link} onclick={() => openDocument(row.parentId!)}>Parent doc</button>{/if}
						<button class={link} onclick={() => openDirectory('documents', 'space-' + row.spaceId)}>Space documents</button>
						<a class="{link} ml-auto" href={documentPath($me!.site, row.id)} target="_blank" rel="noopener noreferrer">Open original <ExternalLink class="size-icon-sm" /></a>
					</div>
					<h1 class="my-4 text-2xl font-semibold wrap-anywhere">{row.title}</h1>
					{#await import('#lib/modules/views/components/documents/reader.svelte') then { default: Reader }}
						<Reader doc={row} site={$me?.site} openPage={openDocument} />
					{/await}
				{:else}
					<div class="flex items-center gap-2 text-small text-text-muted"><Box class="size-icon" />{row.type} · {row.key}</div>
					<h1 class="mt-2 text-2xl font-semibold wrap-anywhere">{row.label}</h1>
					<dl class="my-4 flex flex-wrap gap-6 text-small">
						{#each [['Created', row.created], ['Updated', row.updated]] as [label, stamp]}
							{#if stamp && Number.isFinite(Date.parse(stamp))}
								<div><dt class="text-text-muted">{label}</dt><dd>{new Date(stamp).toLocaleString()}</dd></div>
							{/if}
						{/each}
					</dl>
					<Neighbors item={row} ondenied={status => verify(status)} open={openEntry} />
					<LinkedIssues item={row} ondenied={status => verify(status)} open={onissue} />
				{/if}
			{:else}
				<p class="text-text-muted" role="status">Loading…</p>
			{/if}
		</div>
	{/key}
</div>
