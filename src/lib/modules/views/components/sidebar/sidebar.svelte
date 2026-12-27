<script lang="ts" module>
	import { kept } from '#lib/shared/helpers/ui.ts';

	/** The sections folded, by name. */
	const closed = kept<Record<string, boolean>>('sections', {});
</script>

<script lang="ts">
	import Plus from '@lucide/svelte/icons/plus';
	import Boxes from '@lucide/svelte/icons/boxes';
	import { openAssets } from '#lib/modules/views/model/assets.model.ts';
	import Ellipsis from '@lucide/svelte/icons/ellipsis';
	import ArrowUp from '@lucide/svelte/icons/arrow-up';
	import ArrowDown from '@lucide/svelte/icons/arrow-down';
	import ArrowDownUp from '@lucide/svelte/icons/arrow-down-up';
	import RotateCcw from '@lucide/svelte/icons/rotate-ccw';
	import Settings from '@lucide/svelte/icons/settings';
	import GripVertical from '@lucide/svelte/icons/grip-vertical';
	import Folder from '@lucide/svelte/icons/folder';
	import FolderPlus from '@lucide/svelte/icons/folder-plus';
	import FolderMinus from '@lucide/svelte/icons/folder-minus';
	import Star from '@lucide/svelte/icons/star';
	import StarOff from '@lucide/svelte/icons/star-off';
	import Ticket from '@lucide/svelte/icons/ticket';
	import Inbox from '@lucide/svelte/icons/inbox';
	import Bell from '@lucide/svelte/icons/bell';
	import PenLine from '@lucide/svelte/icons/pen-line';
	import Clock from '@lucide/svelte/icons/clock';
	import PanelsTopLeft from '@lucide/svelte/icons/panels-top-left';
	import Kanban from '@lucide/svelte/icons/square-kanban';
	import Rocket from '@lucide/svelte/icons/rocket';
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import Search from '@lucide/svelte/icons/search';
	import Triangle from '@lucide/svelte/icons/triangle';
	import type { View } from '#lib/shared/jira/api.ts';
	import Eye from '@lucide/svelte/icons/eye';
	import EyeOff from '@lucide/svelte/icons/eye-off';
	import ChevronsDownUp from '@lucide/svelte/icons/chevrons-down-up';
	import ChevronsUpDown from '@lucide/svelte/icons/chevrons-up-down';
	import { Picker } from '#lib/shared/components/picker/index.ts';
	import type { Box } from '#lib/shared/helpers/ui.ts';
	import { Popover } from '#lib/shared/components/popover/index.ts';
	import { UNASSIGNED } from '#lib/shared/helpers/people.ts';
	import { RELEASES, releases, canPin, favoriteGroups, favoriteIds, favoritesError, loadFavorites, moveFavorite, orderedIds, placedIds, pinTitles, jiraStars, favoriteAction, restoreJiraStars, reorderFavorites, resetFavoriteOrder, saveFavoriteFolder, toggleFavorite, chosenFacets, chosenPeople, matches } from '#lib/modules/views/model/index.ts';
	import { SECTIONS, moveDestination, resetSectionOrder, settingsStatus, sidebarSettings, sortOf, type Section } from '#lib/modules/views/model/index.ts';
	import { SettingsStatus } from '#lib/modules/views/components/settings-status/index.ts';
	import { sidebarGestures, keyOf, type Menu, type Target } from './sidebar-gestures.svelte.ts';
	import { byActivity, lastChanges } from '#lib/modules/views/model/sidebar.ts';
	import GoalIcon from '@lucide/svelte/icons/target';
	import ProjectMark from '@lucide/svelte/icons/box';
	import WorkspaceMenu from './workspace-menu.svelte';
	import PersonalSettings from './personal-settings.svelte';
	import { boards, BUILTIN, PLANNING, availableFilters as filters, hiddenBoards, hideBoards, INBOX, toggleBoard, lists, projects, knownSpaces, searchFor, teamError, teamViews, viewScopes } from '#lib/modules/views/model/index.ts';
	import { sharedIcon, viewIcons, ViewSharing } from '#lib/modules/views/components/view-sharing/index.ts';
	import { issues, seen, unread } from '#lib/modules/issue/model/index.ts';
	import { fail, features, me } from '#lib/modules/session/model/index.ts';
	import { ProjectIcon } from '#lib/shared/components/project-icon/index.ts';
	import { MediaQuery } from 'svelte/reactivity';

	let {
		current,
		onpick,
		onissue,
		onsearch,
		onnew,
		compact = false,
		onnewboard,
		onsignout
	}: { current: string; onpick: (id: string) => void; /** An issue picked in Favorites. */ onissue: (key: string) => void; onsearch: () => void; /** New issue. */ onnew: () => void; compact?: boolean; onnewboard?: () => void; onsignout: () => void } = $props();

	// The compact rail leaves both My issues and Recently updated in this menu.
	const phone = new MediaQuery('(max-width: 767px)');
	const hasTabs = $derived(phone.current || compact);

	const ICONS: Record<string, typeof Inbox> = { goals: GoalIcon, projects: ProjectMark, mine: Inbox, reported: PenLine, recent: Clock, search: Search, releases: Rocket, inbox: Bell };
	const byId = $derived(new Map([...BUILTIN, ...PLANNING, INBOX, ...$filters, ...$boards, ...$knownSpaces, ...$releases, RELEASES].map((v) => [v.id, v])));
	const order = (section: Section) => sortOf(section, $sidebarSettings);
	const changes = $derived(SECTIONS.some((s) => order(s) === 'changed') ? lastChanges($issues, $lists) : new Map<string, number>());
	const compare = (section: Section) => byActivity(order(section), $sidebarSettings.recent ?? [], changes,
		section === 'Favorites' ? undefined : $sidebarSettings[`${section}Order`]);
	const views = $derived([...$filters].sort(compare('Views').view));
	const spaces = $derived([...$projects].sort(compare('Spaces').view));
	const sortedBoards = $derived([...$boards].sort(compare('Boards').view));
	const personal = $derived(order('Favorites') === 'personal');
	const favorites = $derived(compare('Favorites'));
	const root = $derived($favoriteGroups?.[0]);
	const folders = $derived.by(() => {
		const list = $favoriteGroups?.slice(1) ?? [];
		return personal && root?.manualFolders ? list : list.sort(favorites.folder);
	});
	const inFolder = $derived(new Set(folders.flatMap(placedIds)));
	const sortedPins = (ids: string[]) => ids.map(favorite).sort(favorites.view).map((v) => v.id);
	const loose = $derived(orderedIds(personal ? root : undefined, sortedPins([...$favoriteIds].filter((id) => !inFolder.has(id)))));
	const contents = $derived(new Map(folders.map((f) => [f.name, orderedIds(personal ? f : undefined, sortedPins(placedIds(f).filter((id) => $favoriteIds.has(id))))])));
	let folded = $state<string[]>([]);
	const visiblePin = (id: string) => !$closed.Favorites && $favoriteIds.has(id) && !folded.some((name) => contents.get(name)?.includes(id));
	const selected = $derived(current.startsWith('r-') && !visiblePin(current) ? RELEASES.id : current);
	function favorite(id: string): View {
		const key = id.slice(2);
		const name = id.startsWith('i-') ? [key, $issues[key]?.summary ?? $pinTitles[key]].filter(Boolean).join(' · ') :
			id.startsWith('b-') ? `Board ${key}` : id.startsWith('r-') ? `Release ${key}` : key;
		return byId.get(id) ?? { id, name, jql: '' };
	}

	// Count unread issues passing the view's people and facets, never the number of results.
	function fresh(v: View) {
		const id = v.id;
		if (id.startsWith('i-')) {
			const issue = $issues[id.slice(2)];
			return issue && unread($seen, issue) ? 1 : 0;
		}
		const people = $chosenPeople[id] ?? ((id.startsWith('p-') || v.board) && $me ? [$me.user.id] : []);
		const facets = $chosenFacets[id] ?? [];
		return ($lists[id]?.keys ?? []).filter((key) => {
			const issue = $issues[key];
			return issue && unread($seen, issue) && (!people.length || people.includes(issue.assignee?.id ?? UNASSIGNED)) && matches(facets, issue);
		}).length;
	}

	// boards hidden on this site, listed only while "N hidden" is open
	const hidden = $derived($hiddenBoards[$me?.site ?? ''] ?? []);
	let showHidden = $state(false);

	const isClosed = (name: string) => $closed[name] ?? (name === 'Views' && $closed.Filters);
	const toggle = (name: string) => closed.set({ ...$closed, [name]: !isClosed(name) });

	type Item = { label: string; Icon: typeof Inbox; run: () => void };
	let menu = $state<Menu | null>(null);
	let sharing = $state.raw<{ view: View; anchor: Box }>();
	let problem = $state('');
	let naming = $state<{ anchor: Box; from: string | null; name: string } | null>(null);
	let saving = $state(false);
	let workspace: WorkspaceMenu;
	let settings = $state.raw<{ owner: HTMLButtonElement; initialSpace: string } | null>(null);

	function action(promise: Promise<void>) {
		problem = '';
		promise.catch((e) => {
			if (e.status === 401) fail(e);
			problem = e.message;
		});
	}

	const visibleBoards = $derived(sortedBoards.filter((b) => !hidden.includes(b.id)));
	const ranks = $derived({
		Views: views.map(v => v.id), Boards: visibleBoards.map(v => v.id), Spaces: spaces.map(v => v.id)
	});
	function peers({ section, group }: Target) {
		if (section && $me?.kind === 'cloud') return ranks[section];
		if (!$canPin || !personal || group === undefined) return [];
		return group === null ? folders.map((f) => f.name) : group ? contents.get(group) ?? [] : loose;
	}
	function moveTo(target: Target, to: number) {
		const ids = [...peers(target)];
		const from = ids.indexOf(keyOf(target));
		if (from < 0 || from === to || to < 0 || to >= ids.length) return;
		if (target.section) return moveDestination(target.section, ids, from, to);
		if (target.group === undefined) return;
		ids.splice(to, 0, ...ids.splice(from, 1));
		action(reorderFavorites(target.group, ids));
	}
	const gestures = sidebarGestures((value) => (menu = value), peers, moveTo);

	function nameFolder(anchor: Box, from: string | null = null) {
		problem = '';
		naming = { anchor, from, name: from ?? '' };
	}
	async function submitFolder() {
		if (!naming || saving) return;
		saving = true;
		try {
			await saveFavoriteFolder(naming.from, naming.name);
			closed.set({ ...$closed, Favorites: false });
			naming = null;
			problem = '';
		} catch (e) {
			problem = (e as Error).message;
		} finally {
			saving = false;
		}
	}

	const menuItems = $derived.by((): Item[] => {
		if (!menu) return [];
		const target = menu;
		const { name, view, group, anchor } = target;
		const items: Item[] = [];
		const ids = peers(target);
		const index = ids.indexOf(keyOf(target));
		if (index >= 0) {
			if (index > 0) items.push({ label: 'Move up', Icon: ArrowUp, run: () => moveTo(target, index - 1) });
			if (index + 1 < ids.length) items.push({ label: 'Move down', Icon: ArrowDown, run: () => moveTo(target, index + 1) });
		}
		if (view) {
			const pinned = $favoriteIds.has(view.id);
			if ($canPin || view.id.startsWith('f-')) items.push({
				label: favoriteAction(pinned, $jiraStars.has(view.id)),
				Icon: pinned ? StarOff : Star, run: () => action(toggleFavorite(view))
			});
			if (pinned && $canPin) {
				if (inFolder.has(view.id)) items.push({ label: 'Move out of folder', Icon: FolderMinus, run: () => action(moveFavorite(view.id, '')) });
				for (const f of folders) if (!placedIds(f).includes(view.id))
					items.push({ label: `Move to ${f.name}`, Icon: Folder, run: () => action(moveFavorite(view.id, f.name)) });
			}
			if ($me?.kind === 'cloud' && /^f-\d+$/.test(view.id))
				items.push({ label: 'Share…', Icon: viewIcons.People,
					run: () => sharing = { view, anchor } });
			if ($me?.kind === 'cloud' && view.id.startsWith('p-'))
				items.push({ label: 'Space settings…', Icon: Settings, run: () => workspace.openSettings(view.id) });
			if (view.board) {
				const off = hidden.includes(view.id);
				items.push({ label: off ? 'Show board' : 'Hide board', Icon: off ? Eye : EyeOff, run: () => toggleBoard(view.id) });
			}
			return items;
		}
		if (group === null) return [
			...items,
			{ label: 'Rename folder', Icon: PenLine, run: () => nameFolder(anchor, name) },
			{ label: 'Remove folder, keep favorites', Icon: FolderMinus, run: () => action(saveFavoriteFolder(name, null)) }
		];
		const out: Item[] = [{ label: isClosed(name) ? 'Expand' : 'Collapse', Icon: isClosed(name) ? ChevronsUpDown : ChevronsDownUp, run: () => toggle(name) }];
		const others = [...($me?.kind === 'cloud' ? ['Workspace'] : []), ...SECTIONS].filter((s) => s !== name);
		if (others.some((s) => !isClosed(s))) out.push({ label: 'Collapse others', Icon: ChevronsDownUp, run: () => closed.set({ ...$closed, ...Object.fromEntries(others.map((s) => [s, true])), [name]: false }) });
		if (name === 'Favorites' && $canPin) {
			out.push({ label: 'New folder', Icon: FolderPlus, run: () => nameFolder(anchor) });
			if (root?.ids.some((id) => id.startsWith('!')))
				out.push({ label: 'Restore Jira favorites', Icon: Star, run: () => action(restoreJiraStars()) });
			if ($favoriteGroups?.some((g) => g.manual || g.manualFolders))
				out.push({ label: 'Reset personal order…', Icon: RotateCcw, run: () => {
					if (confirm('Reset the custom order of favorites and folders on all devices? Your favorites and folders will stay in place.'))
						action(resetFavoriteOrder());
				} });
		}
		if ((name === 'Views' || name === 'Boards' || name === 'Spaces') && $sidebarSettings[`${name}Order`]?.length) {
			out.push({ label: 'Reset personal order…', Icon: RotateCcw, run: () => {
				if (confirm(`Reset your custom order for ${name} on all devices?`)) resetSectionOrder(name);
			} });
		}
		if (name !== 'Workspace' && $me?.kind === 'cloud') out.push({ label: 'Sort sidebar…', Icon: ArrowDownUp, run: () => workspace.openSettings() });
		if (name === 'Views') {
			out.push({ label: 'New view', Icon: Plus, run: newView });
			out.push({ label: 'Find a Jira view…', Icon: Search, run: onsearch });
		}
		if (name === 'Boards') {
			if (onnewboard) out.push({ label: 'New board', Icon: Plus, run: onnewboard });
			if (hidden.length) {
				out.push({ label: showHidden ? 'Hide the hidden list' : `Show ${hidden.length} hidden`, Icon: Eye, run: () => ((showHidden = !showHidden), closed.set({ ...$closed, Boards: false })) });
				out.push({ label: 'Show all boards', Icon: Eye, run: () => hideBoards([]) });
			}
			if (hidden.length < $boards.length) out.push({ label: 'Hide all boards', Icon: EyeOff, run: () => ((showHidden = true), hideBoards($boards.map((b) => b.id))) });
		}
		return out;
	});

	const newView = () => (searchFor('', {}), onpick('search'));

	const more = 'grid size-control shrink-0 place-items-center rounded-md text-text-faint opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 hover:bg-hover hover:text-text';
	const row = 'group flex h-control items-center rounded-md hover:bg-hover has-[:focus-visible]:bg-hover';
	const label = 'flex h-full w-full min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left max-md:gap-3 max-md:pl-3';
</script>

{#snippet actions(target: Target)}
	{#if peers(target).length > 1}
		<button data-action class="{more} touch-none cursor-grab active:cursor-grabbing {target.section && order(target.section) !== 'personal' ? 'more' : 'pointer-coarse:opacity-100'}"
			aria-label={target.section ? 'Reorder or open actions' : `Reorder ${target.name}`}
			aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
			title={`Drag to reorder ${target.name} or click for actions`} aria-haspopup="dialog" onkeydown={(e) => gestures.moveKey(target, e)}
			ontouchstart={(e) => e.stopPropagation()} ontouchend={(e) => e.stopPropagation()}
			onpointerdown={(e) => gestures.grab(target, e)} onpointermove={gestures.dragOver} onpointerup={gestures.drop}
			onpointercancel={gestures.cancelDrag} onlostpointercapture={gestures.cancelDrag}
			onclick={(e) => gestures.openMenu(target, e)}>
			<GripVertical class="size-icon-sm" />
		</button>
	{:else}
		<button data-action class="more {more}" aria-label="More actions" title={"More actions for " + target.name} aria-haspopup="dialog" onclick={(e) => gestures.openMenu(target, e)}><Ellipsis class="size-icon-sm" /></button>
	{/if}
{/snippet}

{#snippet entry(v: View, group?: string, section?: Target['section'])}
	{@const target = { name: v.name, view: v, group, section }}
	{@const active = selected === v.id && visiblePin(v.id) === (group !== undefined)}
	{@const builtin = PLANNING.some(item => item.id === v.id) || BUILTIN.some((item) => item.id === v.id) || v.id === INBOX.id}
	{@const hasMenu = v.id !== 'search' && (!builtin || $favoriteIds.has(v.id)) && ($canPin || ($me?.kind === 'cloud' && v.id.startsWith('p-')) || v.id.startsWith('f-') || !!v.board)}
	{@const issue = v.id.startsWith('i-')}
	{@const shared = sharedIcon($viewScopes[v.id], $teamViews[v.id]?.symbol)}
	{@const Icon = shared ?? ICONS[v.id] ?? (issue ? Ticket : v.id.startsWith('b-') ? Kanban : v.release ? Rocket : PanelsTopLeft)}
	{@const count = fresh(v)}
	<div role="group" aria-label={v.name} data-rank={section || group !== undefined ? v.id : undefined} data-group={group} data-section={section}
		class="{row} {gestures.indicator(target)} {active ? 'bg-selected text-text' : 'text-text-muted max-md:text-text hover:text-text'}"
		oncontextmenu={hasMenu ? (e) => gestures.openMenu(target, e) : undefined} onpointerdown={hasMenu ? (e) => gestures.start(target, e) : undefined}>
		<button class={label} aria-current={active ? 'page' : undefined} title={v.name}
			onkeydown={(e) => gestures.moveKey(target, e)}
			disabled={!issue && !byId.has(v.id) && /^(?:b|r)-/.test(v.id)}
			onclick={() => issue ? onissue(v.id.slice(2)) : onpick(v.id)}>
			{#if v.id.startsWith('p-')}<span class="grid size-icon shrink-0 place-items-center"><ProjectIcon name={v.name} avatar={v.avatar} /></span>
			{:else}<Icon class="size-icon shrink-0 text-text-muted" />{/if}
			<span class="flex-1 truncate">{v.name}</span>
			{#if shared}<span class="sr-only">Shared</span>{/if}
			{#if count}<span class="shrink-0 rounded-full bg-selected px-1.5 text-tiny font-medium text-accent tabular-nums" aria-label="{count} unread" title="{count} unread">{count > 99 ? '99+' : count}</span>{/if}
		</button>
		{#if hasMenu}{@render actions(target)}{/if}
	</div>
{/snippet}

{#snippet heading(name: string)}
	{@const target = { name }}
	<div role="group" aria-label={name} class="group mt-3 mb-0.5 flex h-control items-center text-small font-medium text-text-faint"
		oncontextmenu={(e) => gestures.openMenu(target, e)} onpointerdown={(e) => gestures.start(target, e)}>
		<button class="{label} hover:text-text-muted" aria-expanded={!isClosed(name)} onclick={() => toggle(name)}>
			{name}<Triangle class="size-1.5 fill-current transition-transform {isClosed(name) ? 'rotate-90' : 'rotate-180'}" />
		</button>
		{#if name === 'Favorites' && $canPin}
			<button data-action class="grid size-control place-items-center rounded-md hover:bg-hover hover:text-text" aria-label="New folder" title="New folder" onclick={(e) => nameFolder(e.currentTarget.getBoundingClientRect())}><FolderPlus class="size-icon-sm" /></button>
		{:else if name === 'Views'}
			<button data-action class="grid size-control place-items-center rounded-md hover:bg-hover hover:text-text" aria-label="New view" title="New view" onclick={newView}><Plus class="size-icon-sm" /></button>
		{:else if name === 'Boards' && onnewboard}
			<button data-action class="grid size-control place-items-center rounded-md hover:bg-hover hover:text-text" aria-label="New board" title="New board" onclick={onnewboard}><Plus class="size-icon-sm" /></button>
		{/if}
		{@render actions(target)}
	</div>
{/snippet}

<!-- rows keep their height and the column scrolls: a flex column would squeeze them to fit -->
<nav data-side-menu aria-label="Sidebar" class="sidebar flex h-full w-full select-none flex-col gap-px overflow-y-auto overscroll-contain bg-sidebar *:shrink-0 px-2 pb-[calc(0.5rem+var(--page-bottom))] [-webkit-touch-callout:none]"
	ontouchendcapture={gestures.touchEnd} onpointerdowncapture={gestures.reset} onpointerup={gestures.cancel}
	onpointercancel={gestures.cancel} onpointermove={gestures.move} onclickcapture={gestures.click}>
	<WorkspaceMenu bind:this={workspace} {current} {onpick} {onsearch} {onnew} {compact} {hasTabs} {onsignout}
		onsettings={(value) => settings = value} />

	{#if problem && !naming}<p role="alert" class="sticky top-12 z-10 rounded-md bg-card p-2 text-small text-danger">{problem}</p>{/if}
	{#if !settings && $settingsStatus.failure}<div class="px-2 py-1"><SettingsStatus /></div>{/if}
	{#each BUILTIN as v (v.id)}{#if compact || !phone.current || v.id === 'reported'}{@render entry(v)}{/if}{/each}
	{#if !hasTabs}{@render entry({ id: 'search', name: 'Search', jql: '' })}{/if}
	{#if $me?.kind === 'cloud'}
		{@render heading('Workspace')}
		{#if !$closed.Workspace}
			{#each PLANNING as v (v.id)}{@render entry(v)}{/each}
			{#if $features.assets}
				<div class="{row} text-text-muted max-md:text-text hover:text-text">
					<button class={label} aria-haspopup="dialog" onclick={() => openAssets()}>
						<Boxes class="size-icon shrink-0 text-text-muted" />Assets
					</button>
				</div>
			{/if}
		{/if}
	{/if}

	<section aria-label="Favorites">
		{@render heading('Favorites')}
		{#if !$closed.Favorites}
			{#if $favoritesError}<button class="min-h-control px-2 text-left text-small text-danger" onclick={loadFavorites}>{$favoritesError} Retry</button>{/if}
			{#each folders as folder (folder.name)}
				{@const target = { name: folder.name, group: null }}
				{@const expanded = !folded.includes(folder.name)}
				<div role="group" aria-label={folder.name} data-rank={folder.name} class="{row} {gestures.indicator(target)} text-text-muted" oncontextmenu={(e) => gestures.openMenu(target, e)} onpointerdown={(e) => gestures.start(target, e)}>
					<button class={label} aria-expanded={expanded} onclick={() => (folded = expanded ? [...folded, folder.name] : folded.filter((x) => x !== folder.name))}>
						<Folder class="size-icon shrink-0" /><span class="truncate">{folder.name}</span>
						<ChevronDown class="size-icon-sm shrink-0 {expanded ? '' : '-rotate-90'}" />
					</button>
					{@render actions(target)}
				</div>
				{#if expanded}
					<div class="ml-4 border-l pl-1">
						{#each contents.get(folder.name) ?? [] as id (id)}{@render entry(favorite(id), folder.name)}
						{:else}<p class="px-2 py-1 text-small text-text-faint">Move favorites here from their menu.</p>{/each}
					</div>
				{/if}
			{/each}
			{#each loose as id (id)}{@render entry(favorite(id), '')}{/each}
			{#if !folders.length && !loose.length && !$favoritesError}<p class="px-2 py-1 text-small text-text-faint max-md:px-3">Star a {$canPin ? 'view or issue' : 'view'} to keep it here.</p>{/if}
		{/if}
	</section>
	<section aria-label="Views">
		{@render heading('Views')}
		{#if !isClosed('Views')}
			{#if $teamError}<p class="px-2 py-1 text-small text-danger">{$teamError}</p>{/if}
			{#each views as v (v.id)}{@render entry(v, undefined, 'Views')}
			{:else}<p class="px-2 py-1 text-small text-text-faint max-md:px-3">No saved views</p>{/each}
		{/if}
	</section>
	{#if sortedBoards.length || onnewboard}
	<section aria-label="Boards">
		{@render heading('Boards')}
		{#if !$closed.Boards}
			{#each visibleBoards as v (v.id)}{@render entry(v, undefined, 'Boards')}{/each}
			{#if !sortedBoards.length}<p class="px-2 py-1 text-small text-text-faint max-md:px-3">No boards</p>{/if}
			{#if hidden.length}
				<button class="flex h-control items-center px-2 text-text-faint hover:text-text-muted max-md:px-3" aria-expanded={showHidden} onclick={() => (showHidden = !showHidden)}>{showHidden ? 'Hide' : 'Show'} {hidden.length} hidden</button>
				{#if showHidden}{#each sortedBoards.filter((b) => hidden.includes(b.id)) as v (v.id)}<div class="opacity-60">{@render entry(v)}</div>{/each}{/if}
			{/if}
		{/if}
	</section>
	{/if}
	{#if spaces.length}
		<section aria-label="Spaces">
			{@render heading('Spaces')}
			{#if !$closed.Spaces}{#each spaces as v (v.id)}{@render entry(v, undefined, 'Spaces')}{/each}{/if}
		</section>
	{/if}
	{#if $releases.length}<div class="mt-4">{@render entry(RELEASES)}</div>{/if}
</nav>

{#if settings}
	<PersonalSettings {...settings} onclose={() => (settings = null)} />
{/if}

{#if menu}
	<Picker anchor={menu.anchor} owner={menu.owner} options={menuItems.map((a) => ({ id: a.label, label: a.label, value: a }))} placeholder="{menu.name}…" onpick={(a: Item) => ((menu = null), a.run())} onclose={() => (menu = null)}>
		{#snippet icon(a: Item)}<a.Icon class="size-icon-sm shrink-0 text-text-muted" />{/snippet}
	</Picker>
{/if}

{#if sharing}
	{#key sharing.view.id}
		<ViewSharing {...sharing} onclose={() => sharing = undefined} />
	{/key}
{/if}

{#if naming}
	<Popover anchor={naming.anchor} label={naming.from ? 'Rename folder' : 'New folder'} class="w-64" onclose={() => (naming = null)}>
		<form class="flex flex-col gap-2 p-2" onsubmit={(e) => { e.preventDefault(); submitFolder(); }}>
			<label class="text-small font-medium" for="favorite-name">{naming.from ? 'Rename folder' : 'New folder'}</label>
			<!-- svelte-ignore a11y_autofocus -->
			<input id="favorite-name" class="h-control rounded-md border bg-card px-2" aria-label="Folder name" bind:value={naming.name} autofocus required onkeydown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); naming = null; } }} />
			{#if problem}<p role="alert" class="text-small text-danger">{problem}</p>{/if}
			<div class="flex justify-end gap-2">
				<button type="button" class="h-control rounded-md px-2 hover:bg-hover" onclick={() => (naming = null)}>Cancel</button>
				<button class="h-control rounded-md bg-accent px-3 text-on-accent disabled:opacity-50" disabled={saving || !naming.name.trim()}>{naming.from ? 'Rename' : 'Create'}</button>
			</div>
		</form>
	</Popover>
{/if}

<style>
	.sidebar {
		container: sidebar / inline-size;
		padding-left: max(0.5rem, var(--safe-area-left));
		/* A drawer widened to the right edge still clears the phone's status area. */
		padding-right: max(0.5rem, calc(100% - 100vw + var(--action-inset-right) + 0.5rem));
	}

	.sidebar :global(button), .sidebar :global(button *) {
		-webkit-user-select: none;
		user-select: none;
		-webkit-touch-callout: none;
	}

	/* Keep the actions available to assistive technology and external keyboards on a touch screen. */
	@media (pointer: coarse) {
		.more:not(:focus-visible) {
			position: absolute;
			width: 1px;
			height: 1px;
			clip-path: inset(50%);
			pointer-events: none;
		}
	}

	.sidebar :global(.drop-before) { box-shadow: inset 0 2px var(--accent); }
	.sidebar :global(.drop-after) { box-shadow: inset 0 -2px var(--accent); }
</style>
