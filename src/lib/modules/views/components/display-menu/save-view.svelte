<script lang="ts">
	import { getAbortSignal } from 'svelte';
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import UserRound from '@lucide/svelte/icons/user-round';
	import Users from '@lucide/svelte/icons/users';
	import Undo2 from '@lucide/svelte/icons/undo-2';
	import { me } from '#lib/modules/session/model/index.ts';
	import { discardDisplay, displayDrafts, loadSharing, publication, reviewLatest, saveForEveryone, saveForMe, teamCatalog, teamError, type Access } from '#lib/modules/views/model/index.ts';
	import { GROUPS, ORDERS, type ViewDefaults } from '#lib/shared/jira/view-defaults.ts';
	import { sharingScope } from '#lib/shared/jira/team-view.ts';
	import { Popover } from '#lib/shared/components/popover/index.ts';

	let { view, facetLabel }: { view: string; facetLabel: (id: string) => string } = $props();
	let menu = $state.raw<{ view: string; owner: Element; anchor: DOMRect }>();
	let popover = $state<{ close: () => void }>();
	let access = $state.raw<Access>();
	let error = $state('');
	let confirming = $state<'all' | 'layout'>();
	let saving = $state(false);
	const change = $derived($displayDrafts[view]);
	const shared = $derived($teamCatalog[view]);
	const stale = $derived(change && change.revision !== (shared?.revision ?? null));
	const options = $derived(menu && change && publication(change, shared?.defaults));
	const canShare = $derived(!stale && !$teamError && !!(options?.all || options?.layout));
	// Removing the sole sidebar placement also removes an otherwise empty server row.
	const removed = $derived(stale && !shared && !$teamError);
	const patch = $derived(confirming && options?.[confirming]);
	const allowed = $derived(access && $me?.user.id && access.owner?.accountId === $me.user.id && sharingScope(access) === 'Shared');

	$effect(() => {
		const account = $me;
		const id = menu?.view;
		access = undefined;
		error = '';
		confirming = undefined;
		if (id && (id !== view || !change)) return close();
		if (!id || !account?.oauth || !(canShare || removed)) return;
		const signal = getAbortSignal();
		loadSharing(account, id).then(
			(f) => { if (!signal.aborted) access = f; },
			() => { if (!signal.aborted) error = 'Could not verify access in Jira. Reopen this menu to try again.'; }
		);
	});

	function close() {
		menu = undefined;
	}
	function keydown(event: KeyboardEvent) {
		if (!menu || event.key !== 'Escape' || event.defaultPrevented) return;
		event.preventDefault();
		popover?.close();
	}

	async function publish() {
		if (!access || !allowed || !canShare || !confirming || saving || !change || menu?.view !== view) return;
		saving = true;
		try {
			await saveForEveryone(view, change, access, confirming);
			close();
		} catch (e) {
			// A conflict has already refreshed the catalog. Keep the new access
			// check independent of the previous revision's write error.
			if (!stale) error = (e as Error).message;
			confirming = undefined;
		} finally {
			saving = false;
		}
	}
</script>

<svelte:document onkeydown={keydown} />

{#snippet preview(settings: ViewDefaults)}
	<div class="max-h-32 overflow-y-auto wrap-anywhere">
		{#if settings.mode}<p>Layout · <span class="capitalize">{settings.mode}</span></p>{/if}
		{#if settings.group}<p>Grouping · {GROUPS[settings.group]}</p>{/if}
		{#if settings.subgroup}<p>Subgroup · {GROUPS[settings.subgroup]}</p>{/if}
		{#if settings.boardSubgroup}<p>Board subgroup · {GROUPS[settings.boardSubgroup]}</p>{/if}
		{#if settings.order}<p>Ordering · {ORDERS[settings.order]}</p>{/if}
		{#if settings.direction}<p>Direction · {settings.direction === 'asc' ? 'Ascending' : 'Descending'}</p>{/if}
		{#if settings.show}<p>Properties · {settings.show.join(', ') || 'None'}</p>{/if}
		{#if settings.mrs !== undefined}<p>Merge requests · {settings.mrs ? 'On' : 'Off'}</p>{/if}
		{#if settings.hierarchy !== undefined}<p>Hierarchy · {settings.hierarchy ? 'On' : 'Off'}</p>{/if}
		{#if settings.outside !== undefined}<p>Parents outside the view · {settings.outside ? 'On' : 'Off'}</p>{/if}
		{#if settings.facets}<p>{settings.facets.length ? 'Filters · ' + settings.facets.map(facetLabel).join(', ') : 'Clear shared filters'}</p>{/if}
	</div>
{/snippet}

{#if change}
	<div class="inline-flex shrink-0 items-center rounded-md bg-accent text-on-accent">
		<button class="grid min-h-control min-w-control place-items-center rounded-l-md px-2 text-small font-medium hover:opacity-90"
			aria-label="Save for me" title="Temporary changes · Save for me" disabled={saving} onclick={() => { close(); saveForMe(view); }}>
			<UserRound class="size-icon md:hidden" /><span class="max-md:sr-only">Save for me</span>
		</button>
		<button class="grid size-control place-items-center rounded-r-md border-l border-current/30 hover:opacity-90"
			aria-label="More save options" title="More save options" aria-haspopup="dialog" aria-expanded={!!menu} disabled={saving}
			onclick={(e) => menu = menu ? undefined : { view, owner: e.currentTarget, anchor: e.currentTarget.getBoundingClientRect() }}>
			<ChevronDown class="size-icon-sm" />
		</button>
	</div>
	{#if menu?.view === view}
		<Popover bind:this={popover} anchor={menu.anchor} owner={menu.owner} label="Save view settings" class="w-80" onclose={close}>
			<div class="flex flex-col gap-2 p-3 text-small">
				{#if confirming && patch}
					<h3 class="font-medium wrap-anywhere">Change defaults for {access?.name}?</h3>
					<p class="text-text-muted">Everyone with access will use these defaults in Jiro unless they saved their own. Personal choices, the Jira query and permissions stay unchanged.</p>
					{#if confirming === 'layout'}
						<p class="text-text-muted">Shared filters stay unchanged. Your filter changes remain temporary until you save them for yourself.</p>
					{/if}
					{@render preview(patch)}
					<div class="flex items-center justify-between gap-2">
						<button class="min-h-control px-2 text-text-muted" disabled={saving} onclick={() => confirming = undefined}>Cancel</button>
						<button class="min-h-control rounded-md bg-accent px-3 text-on-accent" disabled={saving || !allowed} onclick={publish}>
							{saving ? 'Saving…' : 'Save shared defaults'}
						</button>
					</div>
				{:else}
					<h3 class="font-medium">Temporary changes</h3>
					<p class="text-text-muted">Your layout and quick filters reset when you leave this view.</p>
					{#if !$me?.oauth}
						<p class="text-text-muted">Shared defaults need Atlassian sign-in.</p>
					{:else if $teamError}
						<p role="alert" class="text-danger">{$teamError}</p>
					{:else if stale}
						<p role="alert" class="text-danger">This view changed. Review the latest defaults before saving again.</p>
						{#if shared}
							{#if shared.defaults}{@render preview(shared.defaults)}{/if}
							<button class="min-h-control rounded-md border px-2 text-left hover:bg-hover" disabled={saving}
								onclick={() => reviewLatest(view, change)}>Reapply my edits to these defaults</button>
						{:else if error}
							<p class="text-danger">{error}</p>
						{:else if !access}
							<p class="text-text-muted">Checking Jira access…</p>
						{:else if allowed}
							<button class="min-h-control rounded-md border px-2 text-left hover:bg-hover" disabled={saving}
								onclick={() => reviewLatest(view, change)}>Reapply my edits without shared defaults</button>
						{:else}
							<p class="text-text-muted">Shared defaults are unavailable. You can save your changes for yourself.</p>
						{/if}
					{:else if error}
						<p role="alert" class="text-danger">{error}</p>
					{:else}
						{#if !options?.all}
							<p class="text-text-muted">{options?.named
								? 'Named filters stay personal. You can share status and status category filters here.'
								: 'People filters and large selections can only be saved for you.'}</p>
						{/if}
						{#if canShare}
							{#if !access}
								<p class="text-text-muted">Checking Jira access…</p>
							{:else if allowed}
								{#if options?.all}
									<button class="flex min-h-control items-center gap-2 rounded-md px-1 text-left hover:bg-hover" onclick={() => confirming = 'all'}>
										<Users class="size-icon-sm shrink-0" />Save for everyone with access
									</button>
								{/if}
								{#if options?.layout}
									<button class="flex min-h-control items-center gap-2 rounded-md px-1 text-left hover:bg-hover" onclick={() => confirming = 'layout'}>
										<Users class="size-icon-sm shrink-0" />Save layout only for everyone with access
									</button>
								{/if}
							{:else}
								<p class="text-text-muted">Only the owner can set defaults for a view shared with specific people, groups or spaces.</p>
							{/if}
						{/if}
					{/if}
					<button class="flex min-h-control items-center gap-2 rounded-md px-1 text-left text-text-muted hover:bg-hover" disabled={saving} onclick={() => { close(); discardDisplay(view); }}>
						<Undo2 class="size-icon-sm" />Discard changes
					</button>
				{/if}
			</div>
		</Popover>
	{/if}
{/if}
