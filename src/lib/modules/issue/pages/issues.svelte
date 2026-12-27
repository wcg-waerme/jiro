<script lang="ts" module>
	import { kept, rem } from '#lib/shared/helpers/ui.ts';

	// the panels' widths in rem, dragged by their edges
	const SIDEBAR = 14;
	const PEEK = 28.75;
	const sideWidth = kept('rem.sidebar', SIDEBAR);
	const peekWidth = kept('rem.peek', PEEK);
</script>

<script lang="ts">
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import { rowSelection } from './row-selection.svelte.ts';
	import { issueNavigation } from './issue-navigation.svelte.ts';
	import { listGestures } from './list-gestures.ts';
	import Command from '@lucide/svelte/icons/command';
	import { Avatar } from '#lib/shared/components/avatar/index.ts';
	import { InboxList } from '#lib/modules/views/components/inbox-list/index.ts';
	import { defaultInboxFilter, INBOX, unreadInbox, settingsStatus, RELEASES, rememberBoard, more, sync } from '#lib/modules/views/model/index.ts';
	import Inbox from '@lucide/svelte/icons/inbox';
	import SquarePen from '@lucide/svelte/icons/square-pen';
	import Menu from '@lucide/svelte/icons/menu';
	import ListFilter from '@lucide/svelte/icons/list-filter';
	import TextSearch from '@lucide/svelte/icons/text-search';
	import SlidersHorizontal from '@lucide/svelte/icons/sliders-horizontal';
	import X from '@lucide/svelte/icons/x';
	import { Spring } from 'svelte/motion';
	import { setContext } from 'svelte';
	import { beforeNavigate } from '$app/navigation';
	import { page } from '$app/state';
	import { CreateBoard } from '#lib/modules/views/components/create-board/index.ts';
	import { CreateIssue } from '#lib/modules/issue/components/create-issue/index.ts';
	import { TransitionForm } from '#lib/modules/issue/components/transition-form/index.ts';
	import { IssueControls } from '#lib/modules/issue/components/issue-controls/index.ts';
	import { IssueList } from '#lib/modules/issue/components/issue-list/index.ts';
	import { Sidebar } from '#lib/modules/views/components/sidebar/index.ts';
	import { TabBar } from '#lib/modules/views/components/tab-bar/index.ts';
	import { issues, moveTo, notice as told, requestFiles, setRequestFiles, seen, undo, unread, type Column } from '#lib/modules/issue/model/index.ts';
	import { me } from '#lib/modules/session/model/index.ts';
	import { ready, signOut } from '#lib/modules/app/model/index.ts';
	import { Resizer } from '#lib/shared/components/resizer/index.ts';
	import { issueView } from './issue-view.svelte.ts';
	import { rowActions } from './row-actions.svelte.ts';
	import RowMenus from './row-menus.svelte';
	import IssueResults from './issue-results.svelte';
	import IssueSync from './issue-sync.svelte';
	import LibraryPage from './library-page.svelte';
	import PlanningPage from './planning-page.svelte';
	import ViewToolbar from './view-toolbar.svelte';
	import IssueCommands from './issue-commands.svelte';

	const data = issueView(() => menuPage);
	const { view, mode, results, capped, key, groups, order, show, hasSnapshot, search } = $derived(data);
	const current = $derived(key ? $issues[key] : undefined);

	let toolbar = $state<ViewToolbar>();
	let rendered = $state<IssueResults>();
	let synchronizer: IssueSync;
	let library = $state<LibraryPage>();
	let planner = $state<PlanningPage>();
	const syncNow = () => library ? library.refresh() : planner ? planner.refresh() : synchronizer.syncNow();
	const signedIn = $derived(!!$me);
	let inboxFilter = $state({ ...defaultInboxFilter });
	let inboxList = $state<ReturnType<typeof InboxList>>();

	const media = matchMedia('(max-width: 767px)');
	let available = $state(0);
	let drawerWidth = $state(18);
	const drawerMax = $derived(Math.min(25, Math.max(13, (available - 14) / rem())));
	let narrow = $state(media.matches);
	media.addEventListener('change', (e) => (narrow = e.matches));

	let drawer = $state(false);
	let railWidth = $state(0);
	const compact = $derived(railWidth > 0);
	const phoneRail = $derived(narrow && compact);
	const menuPage = $derived(phoneRail && !key && (page.params.view === 'menu' || page.state.menuDepth === 0));
	const directory = $derived(!key && !menuPage && (view.id === 'documents' || view.id === 'objects') ? view.id : undefined);
	const planning = $derived(!!directory || (!key && !menuPage && (view.id === 'goals' || view.id === 'projects')));
	const inbox = $derived(view.id === INBOX.id && !key && !menuPage);
	let hideSidebar = $state(false);
	setContext('sheet-actions', sideActions);
	function closeMenus() {
		drawer = false;
		toolbar?.dismiss();
		inboxList?.dismiss();
	}
	function toggleMenu() {
		const show = !drawer;
		closeMenus();
		if (phoneRail) {
			if (menuPage) return;
			if (page.state.menuDepth) history.go(-page.state.menuDepth);
			else go('menu', null, true);
		} else if (narrow || key) drawer = show;
		else hideSidebar = !hideSidebar;
	}
	function openInbox() {
		closeMenus();
		rows.peek = null;
		if (key && view.id === INBOX.id && page.state.fromList) back();
		else go(INBOX.id, null);
	}
	/** Where a touch on the open sidebar began. */
	let swipe: Touch | null = null;
	// the phone's sidebar on a spring: 0 shut, 1 open, a touch past 1 as it lands. It stays in the page while it slides shut
	const slid = new Spring(0, { stiffness: 0.12, damping: 0.6 });
	$effect(() => void slid.set(drawer && !compact ? 1 : 0, { instant: matchMedia('(prefers-reduced-motion: reduce)').matches }));

	// the list keeps at least 360 px beside a quick look
	let vw = $state(innerWidth);
	// the list keeps 22.5rem beside the panel
	const peekMax = $derived(Math.max(22.5, vw / rem() - $sideWidth - 0.5 - 22.5));

	let notice = $state<{ text: string; ok?: boolean } | null>(null);
	let noticeTimer: ReturnType<typeof setTimeout>;
	function say(text: string, ok = false) {
		notice = { text, ok };
		clearTimeout(noticeTimer);
		noticeTimer = setTimeout(() => (notice = null), ok ? 2000 : 6000);
	}
	const report = (e: unknown) => say((e as Error).message);
	// A keyboard shortcut or a manual unread mark can save without an open settings menu.
	const failedSetting = $derived($settingsStatus.failure);
	$effect(() => {
		if (failedSetting?.saving) say('Personal settings are only in this tab. ' + failedSetting.error + ' Retry in Personal settings.');
	});
	/** ⌘Z: the last change to an issue taken back, and said so. */
	const takeBack = () => undo().then((what) => say(what ? `Undone: ${what}` : 'Nothing to undo', !!what), report);
	// what the store has to say on its own: a queued change Jira refused once it was back
	$effect(() => {
		if (!$told) return;
		say($told);
		told.set('');
	});

	const rows = rowSelection(() => !!(key || palette || edits.blocking));
	const edits = rowActions(data, rows, () => toolbar?.dismiss(), say, report);
	const { pickStatus, menuAt } = edits;
	const { lead, clearSelection, pointAt } = rows;
	const marked = $derived(rows.marked);
	const highlighted = $derived(rows.highlighted);
	const peek = $derived(rows.peek);
	const navigationState = issueNavigation({
		get narrow() { return narrow; },
		get phoneRail() { return phoneRail; },
		get menuPage() { return menuPage; },
		get signedIn() { return signedIn; },
		get view() { return view.id; },
		get mode() { return mode; },
		get inbox() { return inbox || planning; },
		get order() { return order; },
		leave() {
			drawer = false;
			edits.reset();
			toolbar?.leave();
		},
		snapshot(listOpen, keys) {
			data.snapshot(listOpen ? rendered?.foldedGroups() ?? null : null, keys);
		}
	}, rows);
	const { go, back, openIssue } = navigationState;
	const issueNav = $derived(navigationState.issueNav);
	const peeked = $derived(peek && !key ? $issues[peek] : undefined);
	const target = $derived(current ?? peeked ?? (highlighted ? $issues[highlighted] : undefined));
	$effect(() => {
		void data.viewId;
		void menuPage;
		inboxFilter = { ...defaultInboxFilter };
	});

	function contextmenu(e: MouseEvent) {
		if (!inbox && !e.shiftKey && menuAt(e.target, e.clientX, e.clientY)) e.preventDefault();
	}

	const touch = matchMedia('(pointer: coarse)').matches;
	const gestures = listGestures({
		get inbox() { return inbox || planning; },
		get compact() { return compact; },
		get find() { return toolbar?.controls().localInput; },
		get canGoBack() { return !!(key || phoneRail || page.state.inApp); },
		back, menuAt
	});
	const { touchstart, touchmove, touchend } = gestures;

	let palette = $state(false);
	/** The new-issue form: open, or open from a board column's + (the issue then goes to that column). */
	let creatingBoard = $state(false);
	let creating = $state<boolean | Column>(false);

	// File objects survive in-app navigation but cannot be restored after leaving the tab.
	beforeNavigate(({ cancel, willUnload }) => {
		if (willUnload && Object.keys(requestFiles.get()).length) cancel();
	});

	function discardFiles(ticket: string) {
		if (!$me || !confirm('Discard all unsent files for ' + ticket + '?')) return;
		setRequestFiles($me, ticket, 'internal', []);
		setRequestFiles($me, ticket, 'public', []);
	}

	// The body already excludes iOS safe areas. Change the neighbour of the issue, never the editor itself.
	const touchIssue = $derived(touch && !!key && available < 75 * rem());
	let splitWidth = $state(18);
	const splitMax = $derived(Math.min(25, Math.max(12, available / rem() - 28)));
	const split = $derived(touchIssue && available >= 50 * rem() && !!issueNav);
	let rail = $state<HTMLElement>();
	$effect(() => {
		const selected = key;
		const el = rail;
		if (!el || !selected) return;
		const frame = requestAnimationFrame(() => el.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest' }));
		return () => cancelAnimationFrame(frame);
	});
</script>

<svelte:window bind:innerWidth={vw} onpointermove={pointAt} onpointerover={pointAt} />
<IssueSync bind:this={synchronizer} reading={current ?? peeked} {data} {rows} navigation={navigationState} {menuPage} {inbox} {report} />

{#snippet navigation()}
	<Sidebar {compact} onnewboard={$me?.kind === 'cloud' ? () => { drawer = false; creatingBoard = true; } : undefined} current={menuPage ? '' : key ? 'i-' + key : view.id} onpick={(id) => ((drawer = false), (rows.peek = null), go(id, null))} onissue={(k) => ((drawer = false), openIssue(k))} onsearch={() => ((drawer = false), (palette = true))} onnew={() => ((drawer = false), (creating = true))} onsignout={() => signOut().catch(report)} />
{/snippet}

{#snippet sideActions(dismiss?: () => void)}
	{#if compact && $me}
		<nav data-side-actions onclickcapture={() => dismiss?.()} class="fixed right-0 bottom-[max(0.75rem,var(--page-bottom))] z-10 flex w-[var(--side-actions)] select-none flex-col items-center gap-3 text-text" aria-label="Tabs">
			{#if current && (issueNav || current.watching !== undefined)}
				<div class="glass flex flex-col rounded-full [&>button]:size-11 [&>button]:justify-center [&>button]:rounded-full" role="group" aria-label="Issue controls">
					<IssueControls issue={current} nav={issueNav} side onerror={report} />
				</div>
			{:else if inbox}
				<div class="glass flex flex-col rounded-full" role="group" aria-label="Inbox controls">
					<button class="grid size-11 place-items-center rounded-full" aria-label="Find in Inbox" onclick={() => { closeMenus(); inboxList?.find(); }}>
						<TextSearch class="size-icon" />
					</button>
					<button data-side-trigger class="grid size-11 place-items-center rounded-full" aria-label="Inbox display" aria-expanded={!!inboxList?.showing()} aria-haspopup="dialog"
						onclick={(e) => {
							const show = !inboxList?.showing();
							closeMenus();
							if (show) inboxList?.showDisplay(e.currentTarget);
						}}><SlidersHorizontal class="size-icon" /></button>
				</div>
			{:else if !key && !menuPage && !planning && view.id !== RELEASES.id}
				{@const { localOpen, badges, onlyMe } = toolbar?.controls() ?? {}}
				<div class="glass flex flex-col rounded-full" role="group" aria-label="View controls">
					{#if !search}
						<button class="grid size-11 place-items-center rounded-full {localOpen ? 'text-accent' : ''}" aria-label="Find in view" aria-pressed={localOpen}
							onclick={() => { closeMenus(); toolbar?.findInView(); }}><TextSearch class="size-icon" /></button>
					{/if}
					<button data-side-trigger class="relative grid size-11 place-items-center rounded-full {badges ? 'text-accent' : ''}" aria-label="Filter"
						onclick={(e) => toolbar?.toggleFilters(e, closeMenus)}>
						<ListFilter class="size-icon" />
						{#if onlyMe}<span class="absolute top-0 right-0"><Avatar user={$me.user} /></span>
						{:else if badges}<span class="absolute top-0 right-0 grid size-4 place-items-center rounded-full bg-accent text-[0.6875rem] text-on-accent">{badges}</span>{/if}
					</button>
					<button data-side-trigger class="grid size-11 place-items-center rounded-full" aria-label="Display"
						onclick={(e) => toolbar?.toggleDisplay(e, closeMenus)}><SlidersHorizontal class="size-icon" /></button>
				</div>
			{/if}
			<div class="glass flex flex-col rounded-full">
				<button class="grid size-11 place-items-center rounded-full" aria-label="Menu" aria-expanded={menuPage || drawer || (!narrow && !key && !hideSidebar)} class:text-accent={menuPage} onclick={toggleMenu}><Menu class="size-icon" /></button>
				<button class="relative grid size-11 place-items-center rounded-full" aria-label="Inbox" aria-current={inbox ? 'page' : undefined} class:text-accent={inbox} onclick={openInbox}>
					<Inbox class="size-icon" />
					{#if $unreadInbox.length}<span class="absolute top-2 right-1.5 size-2 rounded-full bg-accent"></span>{/if}
				</button>
				<button class="grid size-11 place-items-center rounded-full {search && !key && !menuPage ? 'text-accent' : ''}" aria-label="Quick find" title="Quick find (⌘K)"
					onclick={() => { closeMenus(); palette = true; }}><Command class="size-icon" /></button>
			</div>
			<button class="grid size-11 place-items-center rounded-full bg-accent text-on-accent shadow" aria-label="New issue" onclick={() => { closeMenus(); creating = true; }}><SquarePen class="size-icon" /></button>
		</nav>
	{/if}
{/snippet}

{#if $ready && $me}
	<IssueCommands {data} {rows} {edits} navigation={navigationState} {target} inbox={inbox || planning} {menuPage} {phoneRail}
		bind:palette {toolbar} oncreate={() => creating = true} {closeMenus} {syncNow} {takeBack} {say} {report} />
	<div class="pointer-events-none fixed h-0" style:width="var(--side-actions, 0px)" aria-hidden="true" bind:clientWidth={railWidth}></div>
	{@render sideActions()}
	<div bind:clientWidth={available} data-menu-root={menuPage || undefined} class="flex h-full safe-top {narrow && !menuPage ? 'bg-surface' : 'bg-sidebar'}">
		{#if menuPage}
			{@render navigation()}
		{:else if compact && key && drawer}
			<div class="relative min-h-0 shrink-0" style:width={Math.min($sideWidth, splitMax) + 'rem'}>
				{@render navigation()}
			</div>
		{:else if split}
			<nav bind:this={rail} class="relative flex shrink-0 flex-col pt-2" style:width={Math.min(splitWidth, splitMax) + 'rem'} aria-label="Issues in this view">
				<Resizer bind:width={splitWidth} min={12} max={splitMax} initial={18} edge="right" label="Resize issue list" />
				<button class="flex min-h-11 items-center gap-2 px-4 font-medium hover:bg-hover" onclick={back}>
					{#if view.id === INBOX.id}
						<ChevronRight class="size-icon-sm rotate-180" /> Back to Inbox
					{:else}
						<span class="truncate">{view.name}</span><span class="text-text-muted tabular-nums">{order.length}</span>
					{/if}
				</button>
				<IssueList groups={mode === 'board' || hasSnapshot ? [{ id: view.id, label: view.name, issues: order }] : groups} show={show.includes('status') ? ['key', 'status'] : ['key']} unread={(i) => unread($seen, i)} selected={key} onselect={(k) => go(view.id, k, true)} onstatus={pickStatus} more={capped && !data.fixedOrder} onend={() => more(results)} />
			</nav>
		{:else if (!touchIssue && !narrow && !(compact && hideSidebar)) || (!compact && narrow && (drawer || slid.current > 0.001))}
			<!-- narrow screens: the sidebar slides over the page; a strip of its colour to the left covers the overshoot.
			     A swipe to the left shuts it, as a tap beside it does -->
			{#if narrow}<button class="absolute inset-0 z-20 w-full bg-black/40" style:opacity={Math.min(1, slid.current)} aria-label="Close menu" onclick={() => (drawer = false)}></button>{/if}
			<!-- svelte-ignore a11y_no_static_element_interactions -->
			<div class="shrink-0 {narrow ? 'absolute inset-y-0 left-0 z-30 bg-sidebar shadow-[-3rem_0_0_var(--sidebar),0_1.5rem_3rem_-0.75rem_rgb(0_0_0/0.25)] safe-top' : 'relative'}" style:width={(narrow ? Math.min(drawerWidth, drawerMax) : $sideWidth) + "rem"} style:translate={narrow ? `${(slid.current - 1) * 100}% 0` : undefined} ontouchstart={(e) => (swipe = (e.target as Element).closest('[role="separator"]') ? null : e.touches[0])} ontouchend={(e) => narrow && swipe && swipe.clientX - e.changedTouches[0].clientX > 60 && Math.abs(swipe.clientY - e.changedTouches[0].clientY) < 40 && (drawer = false)}>
				{@render navigation()}
				{#if narrow}
					<Resizer bind:width={drawerWidth} min={13} max={drawerMax} initial={18} edge="right" label="Resize sidebar" />
				{:else}<Resizer bind:width={$sideWidth} min={11.25} max={25} initial={SIDEBAR} edge="right" label="Resize sidebar" />{/if}
			</div>
		{/if}

		{#if !menuPage}
		<!-- the page sits inset on the sidebar's background, as in Linear -->
		<div class="flex min-w-0 flex-1 overflow-hidden bg-surface {narrow ? '' : 'my-2 mr-2 rounded-lg border'}">
			<main class="flex min-w-0 flex-1 flex-col" class:can-back={key || phoneRail || page.state.inApp} style:--bulk={marked.length ? '4.5rem' : undefined} onfocusin={(e) => {
				if (inbox) return;
				const row = (e.target as Element).closest<HTMLElement>('[data-key]');
				if (row?.matches(':focus-visible')) lead(row.dataset.key!);
			}} onclickcapture={(e) => {
				const el = e.target as Element;
				if (!key && !peek && !inbox && !gestures.dismissTap && el.closest('[data-issue-scroll]') &&
					!el.closest('[data-key], [data-context-key], button, a, input, select, textarea, [role=button], [contenteditable=true]')) {
					clearSelection();
				}
				if (gestures.dismissTap && el.closest('[data-key]')) { e.preventDefault(); e.stopPropagation(); }
				gestures.clearTap();
			}} oncontextmenu={contextmenu} ontouchstart={touchstart} ontouchmove={touchmove} ontouchend={touchend} ontouchcancel={touchend}>
				{#if !planning}
				<ViewToolbar bind:this={toolbar} {data} navigation={navigationState} {narrow} {compact} {touch}
					hasCursor={!!rows.cursor} {inbox} onmenu={() => drawer = true} {syncNow} {say} {report} />
				{/if}
				{#if key}
					<!-- an issue takes the whole panel -->
					{#if current}
						{#key current.key}
							<!-- Tiptap is loaded with the first issue opened, not with the list -->
							{#await import('#lib/modules/issue/components/issue-detail/issue-detail.svelte') then { default: IssueDetail }}
								<IssueDetail
									issue={current}
									full
									nav={issueNav}
									side={compact}
									onclose={back}
									onopen={openIssue}
									onstatus={pickStatus}
									onerror={report}
								/>
							{/await}
						{/key}
					{:else}
						<div class="flex h-11 shrink-0 items-center px-4 text-text-muted tabular-nums">{key}</div>
						<div class="mx-auto flex w-full max-w-[46rem] animate-pulse flex-col gap-3 p-10" aria-label="Loading {key}">
							<div class="h-6 w-2/3 rounded bg-hover"></div>
							{#each [92, 80, 86, 54] as w (w)}<div class="h-3 rounded bg-hover" style:width="{w}%"></div>{/each}
						</div>
					{/if}
				{:else if directory}
					<LibraryPage bind:this={library} kind={directory} {back} onissue={openIssue} onmenu={narrow && !compact ? () => drawer = true : undefined} />
				{:else if planning}
					<PlanningPage bind:this={planner} kind={view.id === 'goals' ? 'goal' : 'project'} copy={edits.copy}
						{back} onissue={openIssue} {report} onmenu={narrow && !compact ? () => drawer = true : undefined} />
				{:else if inbox}
					<div id="inbox" class="flex min-h-0 flex-1 flex-col pb-[calc(var(--page-bottom)+var(--tab-bar))]">
						<InboxList bind:this={inboxList} {compact} bind:filter={inboxFilter} onselect={openIssue} onmenu={narrow && !compact ? () => (drawer = true) : undefined} />
					</div>
				{:else}
					{#if Object.keys($requestFiles).length}
						<div class="flex shrink-0 gap-1 overflow-x-auto px-3 py-1 text-small text-text-muted" aria-label="Unsent files" role="group">
							{#each Object.keys($requestFiles) as ticket (ticket)}
								<div class="flex shrink-0 items-center rounded-md border">
									<button class="min-h-control px-2 hover:bg-hover pointer-coarse:min-h-11" onclick={() => openIssue(ticket)}>Unsent files · {ticket}</button>
									<button class="grid size-7 place-items-center hover:bg-hover pointer-coarse:size-11" aria-label={'Discard unsent files for ' + ticket} onclick={() => discardFiles(ticket)}><X class="size-icon-sm" /></button>
								</div>
							{/each}
						</div>
					{/if}
					<IssueResults bind:this={rendered} {data} {edits} {rows} navigation={navigationState}
						oncreate={(column) => creating = column ?? true} refresh={() => synchronizer.refresh()} {say} {report} />
				{/if}
			</main>
			{#if narrow && !compact && !key && !peeked && !drawer}<TabBar current={view.id} onpick={(id) => go(id, null)} onnew={() => (creating = true)} />{/if}

			{#if peeked}
				<!-- Space: a quick look beside the list -->
				<div class="flex {narrow ? 'absolute inset-0 z-10 w-full bg-surface safe-top pl-[var(--safe-area-left)] pr-[var(--action-inset-right)]' : 'relative shrink-0 border-l'}" style:width={narrow ? undefined : `${Math.min($peekWidth, peekMax)}rem`}>
					{#if !narrow}<Resizer bind:width={$peekWidth} min={22.5} max={peekMax} initial={PEEK} edge="left" label="Resize issue panel" />{/if}
					{#key peeked.key}
						{#await import('#lib/modules/issue/components/issue-detail/issue-detail.svelte') then { default: IssueDetail }}
							<IssueDetail issue={peeked} onclose={() => (rows.peek = null)} onopen={openIssue} onstatus={pickStatus} onerror={report} />
						{/await}
					{/key}
				</div>
			{/if}
		</div>
		{/if}
	</div>

	<RowMenus {data} {edits} {rows} navigation={navigationState} {narrow} {inbox} {menuPage} {report} />
	{#if creatingBoard}
		<CreateBoard onclose={() => (creatingBoard = false)} oncreated={(board) => {
			rememberBoard(board);
			creatingBoard = false;
			go(board.id, null);
		}} />
	{/if}

	{#if creating}
		<CreateIssue
			project={view.id.startsWith('p-') ? view.id.slice(2) : key || peek || highlighted ? target?.project.key : undefined}
			into={typeof creating === 'object' ? creating.name : undefined}
			onclose={() => (creating = false)}
			oncreated={async (k, more) => {
				// Jira creates in the workflow's first status: a column further on is a transition away
				if (typeof creating === 'object') await moveTo(k, creating.statuses).catch(report);
				sync(results, true);
				if (!more) openIssue(k);
			}}
		/>
	{/if}

	<TransitionForm />

	{#if notice}
		<div class="fixed bottom-[calc(1rem+var(--page-bottom)+var(--tab-bar))] left-[calc(1rem+var(--safe-area-left))] z-50 flex max-w-[min(28rem,calc(100vw-2rem-var(--action-inset-right)-var(--safe-area-left)))] items-start gap-2 rounded-lg border bg-card px-3 py-2 text-small shadow-xl" role={notice.ok ? 'status' : 'alert'}>
			<span class="mt-1 size-1.5 shrink-0 rounded-full {notice.ok ? 'bg-success' : 'bg-danger'}"></span>
			<span class="min-w-0 flex-1 break-words text-text select-text">{notice.text}</span>
			<button class="grid size-5 place-items-center rounded text-text-faint hover:bg-hover hover:text-text" aria-label="Dismiss" onclick={() => (notice = null)}><X class="size-3.5" /></button>
		</div>
	{/if}
{/if}
