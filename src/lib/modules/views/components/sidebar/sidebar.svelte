<script lang="ts" module>
	import { kept } from '#lib/shared/helpers/ui.ts';

	/** The sections folded, by name. */
	const closed = kept<Record<string, boolean>>('sections', {});
</script>

<script lang="ts">
	import Plus from '@lucide/svelte/icons/plus';
	import Ellipsis from '@lucide/svelte/icons/ellipsis';
	import Command from '@lucide/svelte/icons/command';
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
	import { onDestroy } from 'svelte';
	import Inbox from '@lucide/svelte/icons/inbox';
	import Bell from '@lucide/svelte/icons/bell';
	import PenLine from '@lucide/svelte/icons/pen-line';
	import Clock from '@lucide/svelte/icons/clock';
	import PanelsTopLeft from '@lucide/svelte/icons/panels-top-left';
	import Kanban from '@lucide/svelte/icons/square-kanban';
	import Rocket from '@lucide/svelte/icons/rocket';
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import Check from '@lucide/svelte/icons/check';
	import LogOut from '@lucide/svelte/icons/log-out';
	import Search from '@lucide/svelte/icons/search';
	import SquarePen from '@lucide/svelte/icons/square-pen';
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
	import { SECTIONS, sidebarSettings, sortOf, type Section } from '#lib/modules/views/model/index.ts';
	import { byActivity, lastChanges } from '#lib/modules/views/model/sidebar.ts';
	import PersonalSettings from './personal-settings.svelte';
	import { boards, BUILTIN, availableFilters as filters, hiddenBoards, hideBoards, INBOX, toggleBoard, lists, projects, knownSpaces, searchFor, unreadInbox, teamError, teamViews, viewScopes } from '#lib/modules/views/model/index.ts';
	import { sharedIcon, viewIcons, ViewSharing } from '#lib/modules/views/components/view-sharing/index.ts';
	import { issues, seen, unread } from '#lib/modules/issue/model/index.ts';
	import { accounts, error, fail, me, offline } from '#lib/modules/session/model/index.ts';
	import { switchTo } from '#lib/modules/app/model/index.ts';
	import { Avatar } from '#lib/shared/components/avatar/index.ts';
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

	const ICONS: Record<string, typeof Inbox> = { mine: Inbox, reported: PenLine, recent: Clock, search: Search, releases: Rocket, inbox: Bell };
	const byId = $derived(new Map([...BUILTIN, INBOX, ...$filters, ...$boards, ...$knownSpaces, ...$releases, RELEASES].map((v) => [v.id, v])));
	const order = (section: Section) => sortOf(section, $sidebarSettings);
	const changes = $derived(SECTIONS.some((s) => order(s) === 'changed') ? lastChanges($issues, $lists) : new Map<string, number>());
	const compare = (section: Section) => byActivity(order(section), $sidebarSettings.recent ?? [], changes);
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

	// the site's first label names the workspace, as Atlassian does: acme.atlassian.net is "acme"
	const host = (site: string) => new URL(site).hostname.split('.')[0];
	const workspace = $derived($me ? host($me.site) : '');
	let nameWidth = $state(0);
	let nameRoom = $state(0);

	// boards hidden on this site, listed only while "N hidden" is open
	const hidden = $derived($hiddenBoards[$me?.site ?? ''] ?? []);
	let showHidden = $state(false);

	const isClosed = (name: string) => $closed[name] ?? (name === 'Views' && $closed.Filters);
	const toggle = (name: string) => closed.set({ ...$closed, [name]: !isClosed(name) });

	type Item = { label: string; Icon: typeof Inbox; run: () => void };
	// null is a folder heading, '' is a loose pin, undefined is outside Favorites.
	type Target = { name: string; view?: View; group?: string | null };
	type Menu = Target & { anchor: Box; owner: HTMLElement };
	let menu = $state<Menu | null>(null);
	let sharing = $state.raw<{ view: View; anchor: Box }>();
	let problem = $state('');
	let naming = $state<{ anchor: Box; from: string | null; name: string } | null>(null);
	let saving = $state(false);
	let workspaceButton = $state<HTMLButtonElement>();
	let settings = $state(false);
	let settingsSpace = $state('');
	function openSettings() {
		showSettings('');
	}
	function showSettings(id: string) {
		settingsSpace = id;
		document.getElementById('workspace')?.hidePopover();
		settings = true;
	}

	function action(promise: Promise<void>) {
		problem = '';
		promise.catch((e) => {
			if (e.status === 401) fail(e);
			problem = e.message;
		});
	}

	function openMenu(target: Target, e: MouseEvent) {
		e.preventDefault();
		if (drag) return;
		if (hold) held = true;
		cancel();
		const owner = e.currentTarget as HTMLElement;
		const anchor = e.type === 'contextmenu' && (e.clientX || e.clientY)
			? { left: e.clientX, top: e.clientY, right: e.clientX, bottom: e.clientY }
			: owner.getBoundingClientRect();
		menu = { ...target, owner, anchor };
	}
	// iOS does not send contextmenu for a button. Allow small movements without treating a scroll as a hold.
	let hold: { x: number; y: number; timer: ReturnType<typeof setTimeout> } | undefined;
	let held = false;
	function cancel() {
		clearTimeout(hold?.timer);
		hold = undefined;
	}
	onDestroy(cancel);
	function start(target: Target, e: PointerEvent) {
		cancel();
		if (e.pointerType === 'mouse' || !e.isPrimary || (e.target as Element).closest('[data-action]')) return;
		const owner = e.currentTarget as HTMLElement;
		const timer = setTimeout(() => {
			held = true;
			menu = { ...target, owner, anchor: owner.getBoundingClientRect() };
		}, 450);
		hold = { x: e.clientX, y: e.clientY, timer };
	}
	function move(e: PointerEvent) {
		if (hold && Math.hypot(e.clientX - hold.x, e.clientY - hold.y) > 10) cancel();
	}

	const keyOf = (t: Target) => t.view?.id ?? t.name;
	const peers = (group: Target['group']) => !personal || group === undefined ? [] : group === null ? folders.map((f) => f.name) : group ? contents.get(group) ?? [] : loose;
	function moveTo(target: Target, to: number) {
		const ids = [...peers(target.group)];
		const from = ids.indexOf(keyOf(target));
		if (target.group === undefined || from < 0 || from === to || to < 0 || to >= ids.length) return;
		ids.splice(to, 0, ...ids.splice(from, 1));
		action(reorderFavorites(target.group, ids));
	}

	// Only the handle takes over scrolling. The rest of the row still scrolls, opens on tap and has a hold menu.
	let drag = $state<{ id: number; target: Target; y: number; over?: string } | null>(null);
	function grab(target: Target, e: PointerEvent) {
		if (e.button || !e.isPrimary) return;
		e.stopPropagation();
		(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
		drag = { id: e.pointerId, target, y: e.clientY };
	}
	function dragOver(e: PointerEvent) {
		if (!drag || e.pointerId !== drag.id || (!held && Math.abs(e.clientY - drag.y) < 5)) return;
		held = true;
		const row = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-rank]');
		drag.over = row && (row.dataset.group ?? null) === drag.target.group ? row.dataset.rank : undefined;
	}
	function drop(e: PointerEvent) {
		if (!drag || e.pointerId !== drag.id) return;
		dragOver(e);
		if (drag.over) moveTo(drag.target, peers(drag.target.group).indexOf(drag.over));
		drag = null;
	}
	function indicator(target: Target) {
		if (!drag || drag.target.group !== target.group || !drag.over) return '';
		const source = keyOf(drag.target);
		if (source === keyOf(target)) return 'opacity-50';
		if (drag.over !== keyOf(target)) return '';
		const ids = peers(target.group);
		return ids.indexOf(source) < ids.indexOf(drag.over) ? 'drop-after' : 'drop-before';
	}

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
		const ids = peers(group);
		const index = ids.indexOf(keyOf(target));
		if ($canPin && index >= 0) {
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
				items.push({ label: 'Space settings…', Icon: Settings, run: () => showSettings(view.id) });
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
		const others = SECTIONS.filter((s) => s !== name);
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
		if ($me?.kind === 'cloud') out.push({ label: 'Sort sidebar…', Icon: ArrowDownUp, run: openSettings });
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
	{#if $canPin && peers(target.group).length > 1}
		<button data-action class="{more} touch-none cursor-grab active:cursor-grabbing pointer-coarse:opacity-100" aria-label="Reorder {target.name}" title="Drag to reorder or click for actions" aria-haspopup="dialog"
			ontouchstart={(e) => e.stopPropagation()} ontouchend={(e) => e.stopPropagation()}
			onpointerdown={(e) => grab(target, e)} onpointermove={dragOver} onpointerup={drop}
			onpointercancel={() => (drag = null)} onlostpointercapture={() => (drag = null)}
			onclick={(e) => openMenu(target, e)}>
			<GripVertical class="size-icon-sm" />
		</button>
	{:else}
		<button data-action class="more {more}" aria-label="More actions" title={"More actions for " + target.name} aria-haspopup="dialog" onclick={(e) => openMenu(target, e)}><Ellipsis class="size-icon-sm" /></button>
	{/if}
{/snippet}

{#snippet entry(v: View, group?: string)}
	{@const target = { name: v.name, view: v, group }}
	{@const active = selected === v.id && visiblePin(v.id) === (group !== undefined)}
	{@const builtin = BUILTIN.some((item) => item.id === v.id) || v.id === INBOX.id}
	{@const hasMenu = v.id !== 'search' && (!builtin || $favoriteIds.has(v.id)) && ($canPin || ($me?.kind === 'cloud' && v.id.startsWith('p-')) || v.id.startsWith('f-') || !!v.board)}
	{@const issue = v.id.startsWith('i-')}
	{@const shared = sharedIcon($viewScopes[v.id], $teamViews[v.id]?.symbol)}
	{@const Icon = shared ?? ICONS[v.id] ?? (issue ? Ticket : v.id.startsWith('b-') ? Kanban : v.release ? Rocket : PanelsTopLeft)}
	{@const count = fresh(v)}
	<div role="group" aria-label={v.name} data-rank={group === undefined ? undefined : v.id} data-group={group}
		class="{row} {indicator(target)} {active ? 'bg-selected text-text' : 'text-text-muted max-md:text-text hover:text-text'}"
		oncontextmenu={hasMenu ? (e) => openMenu(target, e) : undefined} onpointerdown={hasMenu ? (e) => start(target, e) : undefined}>
		<button class={label} aria-current={active ? 'page' : undefined} title={v.name}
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
		oncontextmenu={(e) => openMenu(target, e)} onpointerdown={(e) => start(target, e)}>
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
	ontouchendcapture={(e) => {
		// Once a hold has opened a sheet, the browser can synthesize its click over the sheet itself.
		if (held && e.cancelable) e.preventDefault();
	}}
	onpointerdowncapture={() => (held = false)} onpointerup={cancel} onpointercancel={cancel} onpointermove={move}
	onclickcapture={(e) => { if (held) { e.preventDefault(); e.stopPropagation(); held = false; } }}>
	<!-- the head stays while the views scroll under it -->
	<div class="rail-head sticky top-0 z-10 flex h-12 shrink-0 items-center gap-1 bg-sidebar [anchor-name:--sidebar-head]">
		<button bind:this={workspaceButton} onclick={() => (settings = false)} class="flex h-control min-w-0 items-center gap-2 rounded-md px-2 hover:bg-hover [anchor-name:--workspace]" popovertarget="workspace" aria-label={workspace} title={$offline ? `Offline, showing the cache: ${$error}` : $error ? `Jira refused: ${$error}` : $me?.site}>
			<span class="relative grid size-5 shrink-0 place-items-center rounded-md bg-accent max-md:rounded-sm text-tiny font-semibold text-on-accent uppercase">
				{workspace[0]}
				<!-- red: no Jira, the cache only; amber: Jira answered with an error -->
				<span data-status class="absolute -right-1 -bottom-1 size-2.5 rounded-full border-2 border-sidebar {$offline ? 'bg-danger' : $error ? 'bg-warning' : 'bg-success'}"></span>
			</span>
			<span class="min-w-0 overflow-hidden" bind:clientWidth={nameRoom}>
				<span class="flex w-max items-center gap-2 whitespace-nowrap font-medium text-text" bind:offsetWidth={nameWidth} class:invisible={nameWidth > nameRoom}>
					{workspace}<ChevronDown class="size-icon-sm text-text-faint" />
				</span>
			</span>
		</button>
		{#if !hasTabs}
			<button class="relative ml-auto grid size-control shrink-0 place-items-center rounded-md text-text-muted hover:bg-hover hover:text-text" aria-label="Inbox" title="Inbox" aria-current={current === INBOX.id ? 'page' : undefined} onclick={() => onpick(INBOX.id)}>
				<Bell class="size-icon" />
				{#if $unreadInbox.length}<span class="absolute top-0.5 right-0.5 grid h-3 min-w-3 place-items-center rounded-full bg-accent px-[0.1875rem] text-[0.5rem] leading-none font-semibold text-on-accent tabular-nums ring-2 ring-sidebar" title="{$unreadInbox.length} unread">{$unreadInbox.length > 9 ? '9+' : $unreadInbox.length}</span>{/if}
			</button>
		{/if}
		{#if !compact}<button class="grid size-control shrink-0 place-items-center rounded-md text-text-muted hover:bg-hover hover:text-text {hasTabs ? 'ml-auto' : ''}" aria-label="Quick find" title="Quick find (⌘K)" onclick={onsearch}><Command class="size-icon" /></button>{/if}
		{#if !hasTabs}<button class="grid size-control shrink-0 place-items-center rounded-md text-text-muted hover:bg-hover hover:text-text" aria-label="New issue" title="New issue (C)" onclick={onnew}><SquarePen class="size-icon" /></button>{/if}
	</div>
	{#if $me}
		<!-- a native popover: light dismiss and Esc come with it -->
		<div id="workspace" popover class="anchored w-60 [position-anchor:--workspace] rounded-lg border bg-card p-1 text-text shadow-xl">
			<div class="flex items-center gap-2 px-2 py-1.5">
				<Avatar user={$me.user} />
				<span class="min-w-0 flex-1 truncate">{$me.user.name}</span>
			</div>
			{#if $me.kind === 'cloud'}
				<button class="flex h-control w-full items-center gap-2 rounded-inner px-2 text-left hover:bg-hover pointer-coarse:min-h-11" aria-haspopup="dialog" onclick={openSettings}><Settings class="size-icon-sm text-text-muted" />Personal settings</button>
			{/if}
			<div class="my-1 border-t"></div>
			{#each $accounts as a (a.site)}
				<button class="flex h-control w-full items-center gap-2 rounded-inner px-2 text-left hover:bg-hover" aria-pressed={a.site === $me.site} title={a.site} onclick={() => a.site !== $me.site && switchTo(a.site)}>
					<span class="grid size-4 shrink-0 place-items-center rounded bg-accent text-[0.625rem] font-semibold text-on-accent uppercase" aria-hidden="true">{host(a.site)[0]}</span>
					<span class="min-w-0 flex-1 truncate">{host(a.site)}</span>
					{#if a.site === $me.site}<Check class="size-icon-sm text-text-muted" />{/if}
				</button>
			{/each}
			<a class="flex h-control w-full items-center gap-2 rounded-inner px-2 text-text-muted hover:bg-hover hover:text-text" href="/login"><Plus class="size-icon-sm" />Add a Jira site</a>
			<div class="my-1 border-t"></div>
			<button class="flex h-control w-full items-center gap-2 rounded-inner px-2 text-left hover:bg-hover" onclick={onsignout}><LogOut class="size-icon-sm text-text-muted" /><span class="truncate">Sign out of {workspace}</span></button>
		</div>
	{/if}

	{#if problem && !naming}<p role="alert" class="sticky top-12 z-10 rounded-md bg-card p-2 text-small text-danger">{problem}</p>{/if}
	{#each BUILTIN as v (v.id)}{#if compact || !phone.current || v.id === 'reported'}{@render entry(v)}{/if}{/each}
	{#if !hasTabs}{@render entry({ id: 'search', name: 'Search', jql: '' })}{/if}

	<section aria-label="Favorites">
		{@render heading('Favorites')}
		{#if !$closed.Favorites}
			{#if $favoritesError}<button class="min-h-control px-2 text-left text-small text-danger" onclick={loadFavorites}>{$favoritesError} Retry</button>{/if}
			{#each folders as folder (folder.name)}
				{@const target = { name: folder.name, group: null }}
				{@const expanded = !folded.includes(folder.name)}
				<div role="group" aria-label={folder.name} data-rank={folder.name} class="{row} {indicator(target)} text-text-muted" oncontextmenu={(e) => openMenu(target, e)} onpointerdown={(e) => start(target, e)}>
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
			{#each views as v (v.id)}{@render entry(v)}
			{:else}<p class="px-2 py-1 text-small text-text-faint max-md:px-3">No saved views</p>{/each}
		{/if}
	</section>
	{#if sortedBoards.length || onnewboard}
	<section aria-label="Boards">
		{@render heading('Boards')}
		{#if !$closed.Boards}
			{#each sortedBoards.filter((b) => !hidden.includes(b.id)) as v (v.id)}{@render entry(v)}{/each}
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
			{#if !$closed.Spaces}{#each spaces as v (v.id)}{@render entry(v)}{/each}{/if}
		</section>
	{/if}
	{#if $releases.length}<div class="mt-4">{@render entry(RELEASES)}</div>{/if}
</nav>

{#if settings && workspaceButton}
	<PersonalSettings initialSpace={settingsSpace} owner={workspaceButton} onclose={() => (settings = false)} />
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

	.sidebar button, .sidebar button :global(*) {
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
