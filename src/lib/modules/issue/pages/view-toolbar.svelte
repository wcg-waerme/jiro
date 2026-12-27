<script lang="ts">
	import WorkReview from './work-review.svelte';
	import Star from '@lucide/svelte/icons/star';
	import Share2 from '@lucide/svelte/icons/share-2';
	import { ViewSharing } from '#lib/modules/views/components/view-sharing/index.ts';
	import { Popover } from '#lib/shared/components/popover/index.ts';
	import { canPin, favoriteIds, jiraStars, favoriteAction, toggleFavorite, viewScopes, overdue, releaseLine, RELEASES, releases, BUILTIN, more, lists, reviewerField, saveFilter, drafts, editFilter, oneLine, saveDraft, searched, asJql, searchText, advancedSearch, isJql, searchFor, saveLayout, sharedFilters, UNAVAILABLE_FILTER, withFilter } from '#lib/modules/views/model/index.ts';
	import { Avatar } from '#lib/shared/components/avatar/index.ts';
	import Menu from '@lucide/svelte/icons/menu';
	import ListFilter from '@lucide/svelte/icons/list-filter';
	import RefreshCw from '@lucide/svelte/icons/refresh-cw';
	import Search from '@lucide/svelte/icons/search';
	import TextSearch from '@lucide/svelte/icons/text-search';
	import SlidersHorizontal from '@lucide/svelte/icons/sliders-horizontal';
	import X from '@lucide/svelte/icons/x';
	import { flushSync, onDestroy, tick } from 'svelte';
	import { DisplayMenu, SaveView } from '#lib/modules/views/components/display-menu/index.ts';
	import { FilterPicker } from '#lib/modules/views/components/filter-picker/index.ts';
	import { SearchFields } from '#lib/modules/views/components/search-fields/index.ts';
	import { groupOf } from '#lib/modules/issue/model/grouping.ts';
	import { UNASSIGNED } from '#lib/shared/helpers/people.ts';
	import { splitQuery } from '#lib/shared/jira/api.ts';
	import { flush, queue } from '#lib/modules/issue/model/index.ts';
	import { me } from '#lib/modules/session/model/index.ts';
	import { type Box } from '#lib/shared/helpers/ui.ts';
	import type { IssueView } from './issue-view.svelte.ts';
	import type { IssueNavigation } from './issue-navigation.svelte.ts';

	let { data, navigation, narrow, compact, touch, hasCursor, inbox, onmenu, syncNow, say, report }: {
		data: IssueView;
		navigation: IssueNavigation;
		narrow: boolean;
		compact: boolean;
		touch: boolean;
		hasCursor: boolean;
		inbox: boolean;
		onmenu: () => void;
		syncNow: () => void;
		say: (text: string) => void;
		report: (e: unknown) => void;
	} = $props();

	const { view, viewId, base, filterView, search, key, selectionScope, mode, display, results, busy, capped, count } = $derived(data);
	const { chosen, facets, filterCount, persons, all, rules, unsupportedFilter, clearFilter, selectPeople, selectFacets } = $derived(data);

	// A field picker should compose with what is being typed, even before Enter runs the search.
	const applied = $derived(filterView ? $drafts[base.id]?.text ?? oneLine(base.jql) : $searched);
	let typed = $state<string | null>(null);
	let editQuery = $state(false);
	const raw = $derived(filterView || $advancedSearch);
	const visibleQuery = $derived(typed ?? (raw ? applied : searchText(applied)));
	const input = $derived(typed === null ? applied : raw || isJql(typed) ? typed : searchText(applied, typed));
	const pending = $derived((filterView || base.id === 'search') && input !== applied);
	function applyInput(q: string, advanced = $advancedSearch) {
		typed = null;
		if (filterView) editFilter(base, q);
		else if (base.id === 'search') searchFor(q, {}, advanced && !!q);
	}
	function editJql() {
		if (filterView) editQuery = true;
		else {
			typed = asJql(input);
			advancedSearch.set(true);
		}
		tick().then(() => document.querySelector<HTMLInputElement>('main input[name=q]')?.focus());
	}
	function toggleJql() {
		if (!$advancedSearch) return editJql();
		if (pending) applyInput(input, false);
		else { typed = null; advancedSearch.set(false); }
	}
	/** Search's name for the view it is saved as; null while not saving. */
	let naming = $state<string | null>(null);
	let star = $state<HTMLButtonElement>();
	const saving = $derived(data.viewSave.pending);
	const systemView = $derived(BUILTIN.some((v) => v.id === view.id) || view.id === 'inbox');
	const starred = $derived($favoriteIds.has(view.id));
	const starAction = $derived(favoriteAction(starred, $jiraStars.has(view.id)));
	function favorite() {
		if (search) naming = naming === null ? '' : null;
		else toggleFavorite(base).catch(report);
	}
	const personLabel = (id: string) => id === $me?.user.id ? 'Me' : id === UNASSIGNED ? 'Unassigned' : persons.find((p) => p.id === id)?.user?.name ?? id;
	function facetLabel(id: string) {
		const value = id.slice(2);
		if (id.startsWith('s:')) return all.find((i) => i.status.id === value)?.status.name ?? value;
		if (id.startsWith('r:')) return `Reporter · ${all.find((i) => i.reporter?.id === value)?.reporter?.name ?? value}`;
		if (id.startsWith('v:')) return `Reviewer · ${all.flatMap((i) => i.reviewers ?? []).find((u) => u.id === value)?.name ?? value}`;
		return value;
	}

	let localOpen = $state(false);
	let localInput = $state<HTMLInputElement>();
	export function findInView() {
		if (narrow || compact) flushSync(() => (localOpen = true));
		localInput?.focus();
	}
	function closeFind() {
		localOpen = false;
		data.query = '';
	}
	let searchFields = $state<ReturnType<typeof SearchFields>>();
	const visualQuery = $derived.by(() => {
		if (search || filterView) return input;
		const quick = withFilter('', chosen, facets, $reviewerField);
		return rules && quick ? '(' + rules + ') AND ' + quick : rules || quick;
	});
	const onlyMe = $derived(!search && filterCount === 1 && chosen[0] === $me?.user.id);
	const badges = $derived(search || rules ? searchFields?.activeCount() || filterCount : filterCount);
	function applyRules(q: string) {
		if (filterView || search) return applyInput(q, $advancedSearch || (typed !== null && isJql(typed)));
		if (q === visualQuery) return;
		const { where } = splitQuery(q);
		data.setRules(where);
	}
	function editRules() {
		const owner = filterPicker?.owner;
		filterPicker = null;
		if (unsupportedFilter) return report(new Error('Set the team or reviewer in JQL first.'));
		if (owner instanceof HTMLButtonElement) searchFields?.showRules(owner);
	}
	// A pending save must not navigate away from the phone menu after this toolbar unmounts.
	let mounted = true;
	onDestroy(() => { mounted = false; });

	// Saving and starring both use the same Jira query. Keep the form open if Jira rejects the name.
	async function saveAs(name: string, pin = false) {
		if (!name.trim()) return;
		await data.viewSave.run(async () => {
			const scope = selectionScope;
			const layout = { ...display, mode };
			if (pending) throw new Error('Press Enter to apply the query first.');
			const v = await saveFilter(name.trim(), data.filterQuery(), pin);
			if (mounted && scope === selectionScope) {
				displayMenu = null;
				naming = null;
			}
			const visibility = viewScopes.get()[v.id];
			if (visibility && visibility !== 'Private') say('Jira saved this view with shared access. Check Share for details.');
			saveLayout(v.id, layout);
			if (mounted && scope === selectionScope && !key && !pending) navigation.go(v.id, null);
		}).catch(report);
	}

	let filterPicker = $state<{ anchor: Box; owner: Element } | null>(null);
	let shareMenu = $state<{ anchor: Box; owner: Element } | null>(null);
	let displayMenu = $state<{ anchor: Box; owner: Element } | null>(null);
	const toggleFrom = (cur: { owner: Element } | null, e: MouseEvent) => (cur?.owner === e.currentTarget ? null : { anchor: (e.currentTarget as Element).getBoundingClientRect(), owner: e.currentTarget as Element });

	$effect(() => {
		void viewId;
		editQuery = false;
		localOpen = false;
	});
	$effect(() => {
		void viewId;
		void applied;
		typed = naming = null;
	});

	export function dismiss() {
		shareMenu = displayMenu = filterPicker = null;
		searchFields?.dismiss();
	}
	export function leave() {
		shareMenu = displayMenu = filterPicker = null;
		typed = naming = null;
	}
	export function resetInput() {
		typed = null;
	}
	export function controls() {
		return { localInput, localOpen, onlyMe, badges, display: !!displayMenu };
	}
	export function closeDisplay() {
		displayMenu = null;
	}
	export function toggleFilters(e: MouseEvent, closeMenus: () => void) {
		const show = !filterPicker && !searchFields?.showing();
		closeMenus();
		if (!show) return;
		if (search) searchFields?.showFilters(e.currentTarget as HTMLButtonElement);
		else filterPicker = toggleFrom(null, e);
	}
	export function toggleDisplay(e: MouseEvent, closeMenus: () => void) {
		const show = !displayMenu;
		closeMenus();
		if (show) displayMenu = toggleFrom(null, e);
	}
</script>

{#if !key && !inbox}
	<!-- A single row on touch screens. Local find borrows the title's space while in use. -->
	<header class="flex h-11 shrink-0 items-center gap-1 px-3 max-md:mb-1.5 max-md:gap-0 max-md:px-2">
		{#if narrow && !compact}
			<button class="grid size-control shrink-0 place-items-center glass rounded-full" aria-label="Menu" onclick={onmenu}><Menu class="size-icon" /></button>
		{/if}
		{#if search}
			<form class="mx-1.5 flex h-control min-w-0 flex-1 items-center pointer-coarse:h-11 gap-1.5 rounded-md border bg-card px-2 ring-within max-md:rounded-full" onsubmit={(e) => (e.preventDefault(), e.currentTarget.querySelector('input')?.blur(), applyInput(input, $advancedSearch || (typed !== null && isJql(typed))))}>
				<Search class="size-icon-sm shrink-0 text-text-faint max-md:hidden" />
				<!-- svelte-ignore a11y_autofocus -->
				<input class="h-full min-w-0 flex-1 bg-transparent text-text outline-none placeholder:text-text-faint max-md:px-1 max-md:text-base" type="search" name="q" aria-label="Search Jira" placeholder={$advancedSearch ? 'Enter JQL' : 'Search Jira'} value={visibleQuery} oninput={(e) => (typed = e.currentTarget.value)} autofocus={!hasCursor} />
				<button type="button" class="min-h-control shrink-0 rounded px-1 text-small text-text-muted aria-pressed:bg-accent-tint aria-pressed:text-accent" aria-pressed={$advancedSearch} aria-label={$advancedSearch ? 'Hide JQL' : 'Show JQL'} onclick={toggleJql}>JQL</button>
			</form>
		{:else if (!narrow && !compact) || !localOpen}
			<div class="flex min-w-0 items-center gap-1 max-md:ml-2 max-md:flex-1">
				<!-- a release: the way back up to the page that lists them -->
				{#if view.release}<button class="shrink-0 rounded-md px-1 text-control text-text-faint hover:bg-hover hover:text-text" onclick={() => navigation.go(RELEASES.id, null)}>Releases</button><span class="shrink-0 text-text-faint" aria-hidden="true">›</span>{/if}
				<h1 title={view.id === 'recent' ? 'Issues assigned to you, reported by you or watched by you, updated in the last 14 days' : view.name} class="min-w-0 truncate text-title font-medium text-text max-md:text-[1.0625rem] max-md:font-semibold">{view.name}</h1>
				<!-- a release: whose it is, its dates, how much of it is done -->
				{#if view.release}<span class="min-w-0 shrink truncate text-small {overdue(view) ? 'text-danger' : 'text-text-faint'}" data-release>{releaseLine(view, all)}</span>{/if}
			</div>
		{/if}
		{#if (!search && base !== UNAVAILABLE_FILTER && (!systemView || starred) && (filterView || $canPin) && view.id !== RELEASES.id && !(narrow && localOpen)) || (search && view.jql && !pending)}
			<button bind:this={star} class="grid size-control shrink-0 place-items-center rounded-full hover:bg-hover {starred ? 'text-warning' : 'text-text-faint hover:text-text'}"
				aria-label={search ? 'Save search to Favorites' : starAction}
				title={search ? 'Save search to Favorites' : starAction}
				aria-pressed={search ? undefined : starred} disabled={saving} onclick={favorite}>
				<Star class="size-icon-sm {starred ? 'fill-current' : ''}" />
			</button>
			{#if naming !== null && star}
				<Popover anchor={star.getBoundingClientRect()} owner={star} label="Save search to Favorites" class="w-72" onclose={() => (naming = null)}>
					<form class="flex flex-col gap-2 p-2" onsubmit={(e) => (e.preventDefault(), saveAs(naming ?? '', true))}>
						<label class="flex flex-col gap-1 text-small text-text-muted">
							View name
							<!-- svelte-ignore a11y_autofocus -->
							<input class="h-control min-w-0 rounded-md border bg-card px-2 text-ui text-text max-md:text-base" placeholder="Name this search" bind:value={naming} autofocus />
						</label>
						<button class="h-control rounded-md bg-accent px-3 text-control font-medium text-on-accent disabled:opacity-50" disabled={saving || !naming.trim()}>Save to Favorites</button>
					</form>
				</Popover>
			{/if}
		{/if}
		{#if !narrow || view.id === RELEASES.id}
			<!-- Search: what it found, said so; nothing before it was asked -->
			{#if capped}
				<!-- Jira has more than is synced: "+", said on hover; a click brings 1000 more (the list does it on its own as it scrolls) -->
				<button
					class="shrink-0 rounded-md px-1 text-small text-text-faint tabular-nums hover:bg-hover hover:text-text disabled:opacity-60"
					data-tip="Only the first {$lists[results.id]?.keys.length} issues of this view are synced. Click to load 1000 more{mode === 'list' ? ', or scroll to the end' : ''}"
					disabled={busy}
					onclick={() => more(results).catch(report)}>{count}+{view.id === 'search' ? ' found' : ''}</button
				>
			{:else if view.id === RELEASES.id}<span class="shrink-0 text-small text-text-faint tabular-nums">{$releases.length}</span>
			{:else if view.id !== 'search' || view.jql}<span class="shrink-0 text-small text-text-faint tabular-nums">{count}{view.id === 'search' ? ' found' : ''}</span>{/if}
			<button
				class="grid size-6 shrink-0 max-md:size-control place-items-center rounded-md text-text-faint hover:bg-hover hover:text-text"
				aria-label="Sync"
				title={$lists[results.id] ? `Synced ${new Date($lists[results.id].at).toLocaleTimeString()}` : 'Sync'}
				onclick={syncNow}
			>
				<!-- Jira's state is the dot by the workspace, top left -->
				<RefreshCw class="size-3 max-md:size-icon-sm {busy ? 'animate-spin' : ''}" />
			</button>
		{/if}
		{#if $me}
			<WorkReview open={(id) => navigation.go(view.id, id)} {report} />
		{/if}
		{#if $queue.length}
			<!-- changes made with no Jira to tell: sent when it answers -->
			<button class="flex h-6 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-small text-warning hover:bg-hover" title={`Unsent changes (older changes require review):\n${$queue.map((w) => `${w.label} (${w.key})`).join('\n')}`} onclick={() => flush()}>
				{$queue.length}<span class="max-md:sr-only"> unsent</span>
			</button>
		{/if}
		{#if view.id !== RELEASES.id}
			{#if !search && ((!narrow && !compact) || localOpen)}
				<label class="ml-auto flex h-control w-7 items-center pointer-coarse:h-11 gap-1.5 rounded-md px-2 text-text-faint transition-[width] ring-within hover:bg-hover focus-within:w-44 focus-within:border focus-within:bg-card has-[input:not(:placeholder-shown)]:w-44 has-[input:not(:placeholder-shown)]:border max-md:mx-1.5 max-md:min-w-0 max-md:flex-1 max-md:rounded-full max-md:border" title="Find in view (/)">
					<TextSearch class="size-icon-sm shrink-0 max-md:hidden" />
					<input bind:this={localInput} class="h-full w-0 min-w-0 flex-1 bg-transparent text-text outline-none placeholder:text-text-faint max-md:text-base" type="search" aria-label="Find in view" placeholder="Key, title or assignee…" bind:value={data.query}
						onblur={() => { if (!data.query) localOpen = false; }} onkeydown={(e) => { if (e.key === 'Escape') { e.preventDefault(); closeFind(); e.currentTarget.blur(); } }} />
				</label>
			{/if}
			<div class="flex shrink-0 items-center gap-1 [&:not(:has(button))]:hidden max-md:glass max-md:gap-0 max-md:rounded-full max-md:*:rounded-full">
				{#if narrow && !compact && !search && !localOpen}
					<button class="grid size-control place-items-center" aria-label="Find in view" onclick={findInView}><TextSearch class="size-icon" /></button>
				{/if}
				{#if filterView && !(narrow && localOpen)}
					<SaveView view={view.id} {facetLabel} />
					{#if $me?.kind === 'cloud'}
						{@const scope = $viewScopes[base.id]}
						<button class="flex min-h-control min-w-control shrink-0 items-center justify-center gap-1 rounded-md px-2 text-small text-text-muted hover:bg-hover hover:text-text" aria-label="Share view"
							title={scope ? 'Share view · ' + scope : 'Share view'} onclick={(e) => shareMenu = toggleFrom(shareMenu, e)}>
							<Share2 class="size-icon-sm" />
							{#if scope && !narrow && !compact}<span>{scope}</span>{/if}
						</button>
					{/if}
					<button class="min-h-control rounded-md px-2 text-small text-text-muted aria-pressed:text-accent" aria-label="Edit view query" aria-pressed={editQuery} onclick={() => {
						if (editQuery) { editQuery = false; typed = null; }
						else editJql();
					}}>JQL</button>
				{/if}
				{#if !compact && (!search || narrow || touch)}
					<button class="relative flex h-control min-w-control shrink-0 items-center justify-center gap-1.5 rounded-md px-2 text-control {badges ? 'bg-accent-tint text-accent' : 'text-text-faint hover:bg-hover hover:text-text max-md:text-text'}"
						aria-label="Filter" title={badges ? badges + ' active filters' : 'Filter'}
						onclick={(e) => search ? searchFields?.showFilters(e.currentTarget) : (filterPicker = toggleFrom(filterPicker, e))}>
						<ListFilter class="size-icon" />
						{#if onlyMe && $me}<Avatar user={$me.user} />{:else if badges}<span class="max-md:absolute max-md:top-0 max-md:right-0 max-md:grid max-md:size-4 max-md:place-items-center max-md:rounded-full max-md:bg-accent max-md:text-[0.6875rem] max-md:font-medium max-md:text-on-accent">{badges}</span>{/if}
					</button>
				{/if}
				{#if !compact}<button class="grid size-control shrink-0 place-items-center rounded-md text-text-faint hover:bg-hover hover:text-text max-md:text-text" aria-label="Display" title="Display" onclick={(e) => (displayMenu = toggleFrom(displayMenu, e))}>
					<SlidersHorizontal class="size-icon" />
				</button>{/if}
			</div>
		{/if}
	</header>
	{#if filterView && (editQuery || $drafts[base.id] !== undefined)}
		<!-- A view stays a draft until Save explicitly updates the Jira filter. -->
		{@const draft = $drafts[base.id]}
		<div class="flex items-center gap-1 px-3 pb-2">
			{#if editQuery}<form class="flex h-control min-w-0 flex-1 items-center gap-1.5 rounded-md border bg-card px-2 ring-within" onsubmit={(e) => (e.preventDefault(), e.currentTarget.querySelector('input')?.blur(), applyInput(input, $advancedSearch || (typed !== null && isJql(typed))))}>
				<Search class="size-icon-sm shrink-0 text-text-faint" />
				<input class="h-full min-w-0 flex-1 bg-transparent text-text outline-none placeholder:text-text-faint" type="search" name="q" aria-label="View query" placeholder="Enter JQL" value={input} oninput={(e) => (typed = e.currentTarget.value)} />
			</form>{:else}<span class="min-w-0 flex-1 truncate text-small text-text-muted">Unsaved view changes</span>{/if}
			{#if draft !== undefined}
				<button class="h-control shrink-0 rounded-md px-2 text-control text-text-muted hover:bg-hover hover:text-text" onclick={() => applyInput(oneLine(base.jql))}>Revert</button>
				<button class="h-control shrink-0 rounded-md bg-accent px-2 text-control text-on-accent hover:opacity-90" disabled={pending} title={pending ? "Press Enter to apply the query before saving" : "Update the query in Jira for everyone with access"} onclick={() => saveDraft(base).catch(report)}>{$sharedFilters.has(base.id) ? 'Save query' : 'Save'}</button>
			{/if}
		</div>
	{/if}
	{#key base.id}
		<SearchFields bind:this={searchFields} q={visualQuery} compact={touch || !(search || (filterView && editQuery))}
			onchange={applyRules} oneditjql={search || filterView ? editJql : undefined} />
	{/key}
	{#if filterCount && !search && !narrow && !touch}
		<div class="flex shrink-0 items-center gap-1.5 overflow-x-auto px-3 pb-2">
			{#each [...chosen.map((id) => `p:${id}`), ...facets] as id (id)}
				{@const person = id.startsWith('p:')}
				{@const name = person ? personLabel(id.slice(2)) : facetLabel(id)}
				<button class="flex h-chip max-w-56 shrink-0 items-center gap-1 rounded-md bg-accent-tint px-2 text-small hover:bg-hover pointer-coarse:min-h-11"
					aria-label="Remove {name} filter"
					onclick={() => person ? selectPeople(chosen.filter((p) => p !== id.slice(2))) : selectFacets(facets.filter((f) => f !== id))}>
					<span class="truncate">{name}</span><X class="size-icon-sm shrink-0 text-text-muted" />
				</button>
			{/each}
		</div>
	{/if}
{/if}

{#if filterPicker}
	<FilterPicker anchor={filterPicker.anchor} owner={filterPicker.owner} onpeople={selectPeople} onfacets={selectFacets} {all} {persons} {chosen} {facets} onrules={view.jql ? editRules : undefined} rulesLabel={filterView ? 'Edit view rules' : 'Rules'} onclear={clearFilter} hasRules={!!rules} onclose={() => (filterPicker = null)} />
{/if}

{#if shareMenu && filterView}
	{#key base.id}
		<ViewSharing {...shareMenu} view={base} onclose={() => shareMenu = null} />
	{/key}
{/if}
{#if displayMenu}
	<DisplayMenu anchor={displayMenu.anchor} owner={displayMenu.owner} view={view.id} {mode} group={groupOf(view)} onsave={saveAs} {saving} onrefresh={syncNow} onmore={capped ? () => more(results).catch(report) : undefined} {count} onclose={() => (displayMenu = null)} />
{/if}
