<script lang="ts">
	import { flushSync, tick, untrack } from 'svelte';
	import { batch } from 'nanostores';
	import AtSign from '@lucide/svelte/icons/at-sign';
	import CheckCheck from '@lucide/svelte/icons/check-check';
	import CircleCheck from '@lucide/svelte/icons/circle-check';
	import CircleX from '@lucide/svelte/icons/circle-x';
	import Ellipsis from '@lucide/svelte/icons/ellipsis';
	import Menu from '@lucide/svelte/icons/menu';
	import Search from '@lucide/svelte/icons/search';
	import SlidersHorizontal from '@lucide/svelte/icons/sliders-horizontal';
	import X from '@lucide/svelte/icons/x';
	import { issues, type Event } from '#lib/modules/issue/model/index.ts';
	import {
		canTriage, defaultInboxFilter, inboxDisplay, inboxItems, inboxRows, inboxTriage, INBOX_TYPES, INBOX_WINDOW_MS, markInboxRead, markInboxUnread,
		setInboxTriage, triageError, triageNow, type InboxEntry, type InboxFilter, type InboxRow
	} from '#lib/modules/views/model/index.ts';
	import { ago } from '#lib/shared/helpers/ui.ts';
	import { Avatar } from '#lib/shared/components/avatar/index.ts';
	import { Picker } from '#lib/shared/components/picker/index.ts';
	import { Popover } from '#lib/shared/components/popover/index.ts';
	import { StatusIcon } from '#lib/modules/issue/components/status-icon/index.ts';
	import Display from './display.svelte';

	let { filter = $bindable(), onselect, onmenu, compact = false }: {
		filter: InboxFilter;
		onselect: (key: string) => void;
		onmenu?: () => void;
		compact?: boolean;
	} = $props();

	const rows = $derived(inboxRows($inboxItems, $issues, $inboxDisplay, filter, $triageNow));
	const unread = $derived(new Set($inboxItems.filter((i) => i.unread && i.folder === 'Inbox').map((i) => i.event.key)));
	const show = $derived($inboxDisplay.show);
	const VERB: Record<Event['kind'], string> = { mention: 'mentioned you:', comment: 'commented:', assigned: '', status: 'moved it', change: '', failed: '', passed: '' };
	const icon = 'grid size-control shrink-0 place-items-center rounded-md text-text-muted hover:bg-hover hover:text-text pointer-coarse:size-11';
	const scope = 'min-h-control rounded-md px-2 text-small pointer-coarse:min-h-11 pointer-coarse:min-w-11';
	let list = $state<HTMLDivElement>();
	let input = $state<HTMLInputElement>();
	let search = $state<HTMLButtonElement>();
	let display = $state<{ owner: HTMLButtonElement; anchor: DOMRect } | null>(null);
	let finding = $state(untrack(() => !!filter.query));

	export function dismiss() {
		menu = display = null;
	}
	export function showing() {
		return !!display;
	}
	export function showDisplay(owner: HTMLButtonElement) {
		menu = null;
		display = { owner, anchor: owner.getBoundingClientRect() };
	}
	export function find() {
		dismiss();
		flushSync(() => (finding = true));
		input?.focus({ preventScroll: true });
		input?.select();
	}
	function closeFind() {
		filter.query = '';
		flushSync(() => (finding = false));
		(search ?? document.querySelector<HTMLElement>('[data-side-actions] [aria-label="Find in Inbox"]'))?.focus({ preventScroll: true });
	}
	function reset() {
		filter = { ...defaultInboxFilter };
		closeFind();
	}

	// All active issues, even when some have been filtered out of the list.
	function markAll() {
		batch(() => unread.forEach(markInboxRead));
	}
	const buttons = () => [...(list?.querySelectorAll<HTMLButtonElement>('button[data-key]') ?? [])];
	function focusRow(index: number) {
		const all = buttons();
		const row = all[Math.max(0, Math.min(index, all.length - 1))];
		if (!row) return search?.focus({ preventScroll: true });
		row.focus({ preventScroll: true });
		row.scrollIntoView({ block: 'nearest' });
	}
	function toggle(row: InboxRow) {
		const n = rows.indexOf(row);
		if (row.unread) markInboxRead(row.last.key);
		else markInboxUnread(row.last);
		if (filter.unreadOnly) tick().then(() => focusRow(n));
	}

	let menu = $state<{ owner: HTMLButtonElement; anchor: DOMRect; row: InboxRow; before: InboxEntry | null } | null>(null);
	let saving = $state('');
	const labels = { hour: 'Snooze for 1 hour', tomorrow: 'Snooze until 9 AM tomorrow', week: 'Snooze for 1 week', dismiss: 'Dismiss', restore: 'Restore', unsnooze: 'Unsnooze' };
	type Action = keyof typeof labels;
	const actions = $derived<Action[]>(menu?.row.folder === 'Dismissed' ? ['restore'] : menu?.row.folder === 'Snoozed' ? ['unsnooze'] :
		['hour', 'tomorrow', 'week', 'dismiss']);
	async function triage(action: Action) {
		if (!menu || saving) return;
		const { row, owner, before } = menu;
		const { key, at } = row.last;
		const index = rows.findIndex((r) => r.last.key === key);
		menu = null;
		saving = key;
		try {
			const save = (next: InboxEntry | null) => setInboxTriage(key, next, before);
			const { dismissedAt, snoozedUntil } = before ?? {};
			const dismissed = dismissedAt && Date.parse(dismissedAt) >= Date.now() - INBOX_WINDOW_MS ? { dismissedAt } : null;
			if (action === 'restore') await save(snoozedUntil && Date.parse(snoozedUntil) > Date.now() ? { snoozedUntil } : null);
			else if (action === 'unsnooze') await save(dismissed);
			else if (action === 'dismiss') await save({ dismissedAt: new Date(at).toISOString() });
			else {
				const until = new Date();
				if (action === 'hour') until.setTime(until.getTime() + 3600000);
				else {
					until.setDate(until.getDate() + (action === 'week' ? 7 : 1));
					if (action === 'tomorrow') until.setHours(9, 0, 0, 0);
				}
				await save({ ...dismissed, snoozedUntil: until.toISOString() });
			}
			await tick();
			if (document.activeElement === document.body || document.activeElement === owner) focusRow(index);
		} catch (error) {
			if (!$triageError) triageError.set((error as Error).message);
			tick().then(() => owner.focus({ preventScroll: true }));
		} finally {
			saving = '';
		}
	}

	// Let the page handle Escape unless a local control owns it.
	function keydown(e: KeyboardEvent) {
		if (e.defaultPrevented || e.isComposing || !(e.target instanceof HTMLElement)) return;
		if ((display || menu) && e.key === 'Escape') {
			e.preventDefault();
			const owner = (display ?? menu)?.owner;
			dismiss();
			tick().then(() => owner?.focus({ preventScroll: true }));
			return;
		}
		if (display || menu || document.querySelector('[role=dialog]:not(dialog), dialog[open], :popover-open')) return;
		const target = e.target;
		const k = e.key.toLowerCase();
		if ((e.metaKey || e.ctrlKey) && !e.shiftKey && k === 'f') {
			e.preventDefault();
			return find();
		}
		if (e.key === 'Escape') {
			if (finding) {
				e.preventDefault();
				closeFind();
			}
			return;
		}
		if (e.metaKey || e.ctrlKey || target.matches('select,textarea') || target.isContentEditable) return;
		if (target === input && e.key === 'Enter' && rows.length) {
			e.preventDefault();
			return onselect(rows[0].last.key);
		}
		if (target.matches('input') && (target !== input || !['ArrowUp', 'ArrowDown'].includes(e.key))) return;
		if (!target.closest('#inbox') && target !== document.body && !target.closest('[aria-label=Inbox]')) return;
		if (e.altKey) {
			// Option+U on macOS produces a dead key.
			if ((e.code === 'KeyU' || k === 'u') && !e.shiftKey) {
				e.preventDefault();
				if (!e.repeat) markAll();
			}
			return;
		}
		const key = target.closest<HTMLElement>('[data-inbox-row]')?.dataset.inboxRow;
		const index = rows.findIndex((row) => row.last.key === key);
		if (k === 'j' || k === 'k' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
			e.preventDefault();
			const step = k === 'j' || e.key === 'ArrowDown' ? 1 : -1;
			focusRow(index === -1 && step < 0 ? rows.length - 1 : index + step);
		} else if (k === 'u' && index !== -1) {
			e.preventDefault();
			if (!e.repeat) toggle(rows[index]);
		}
	}
</script>

<svelte:document onkeydown={keydown} />

<header class="shrink-0 border-b px-2 pb-1 md:px-3">
	<div class="flex min-h-11 items-center gap-1">
		{#if onmenu}<button class="{icon} glass rounded-full" aria-label="Menu" onclick={onmenu}><Menu class="size-icon" /></button>{/if}
		{#if finding}
			<div class="ring-within flex min-w-0 flex-1 items-center gap-2 rounded-md border bg-card pl-2 max-md:rounded-full">
				<Search class="size-icon-sm shrink-0 text-text-muted" />
				<input class="h-control min-w-0 flex-1 outline-none placeholder:text-text-faint" type="search" bind:this={input} bind:value={filter.query} aria-label="Find in Inbox" placeholder="Title, key, person or text…" />
				<span class="text-small text-text-muted tabular-nums" role="status">{rows.length} found</span>
				<button class={icon} aria-label="Close find" onclick={closeFind}><X class="size-icon-sm" /></button>
			</div>
		{:else}
			<h1 class="px-1 font-semibold">Inbox</h1>
			<select class="mr-auto h-control min-w-0 max-w-48 truncate rounded-md pl-1 text-text-muted hover:bg-hover pointer-coarse:min-h-11" aria-label="Inbox filter"
				value={filter.type} onchange={(e) => { filter.type = e.currentTarget.value as InboxFilter['type']; filter.scope = 'All'; }}>
				<option value="">All types</option>
				{#each Object.entries(INBOX_TYPES) as [id, label] (id)}<option value={id}>{label}</option>{/each}
				{#if $canTriage}
					<optgroup label="Saved activity">
						<option value="Snoozed">Snoozed</option>
						<option value="Dismissed">Dismissed</option>
					</optgroup>
				{/if}
			</select>
			{#if unread.size}
				<button class={icon} title="Mark all read (⌥U)" aria-label="Mark all read" aria-keyshortcuts="Alt+U" onclick={markAll}><CheckCheck class="size-icon" /></button>
			{/if}
			{#if !compact}
				<button bind:this={search} class={icon} title="Find in Inbox (⌘F)" aria-label="Find in Inbox" aria-keyshortcuts="Meta+F Control+F" onclick={find}><Search class="size-icon" /></button>
				<button class={icon} aria-label="Inbox display" title="Inbox display" aria-expanded={!!display} aria-haspopup="dialog"
					onclick={(e) => display ? dismiss() : showDisplay(e.currentTarget)}><SlidersHorizontal class="size-icon" /></button>
			{/if}
		{/if}
	</div>
	<div class="flex flex-wrap items-center gap-0.5">
		{#if $inboxDisplay.priority}
			{#each ['All', 'Priority', 'Other'] as const as tab (tab)}
				<button class="{scope} {filter.scope === tab ? 'bg-selected font-medium' : 'text-text-muted hover:bg-hover'}" aria-pressed={filter.scope === tab} onclick={() => (filter.scope = tab)}>{tab}</button>
			{/each}
		{/if}
		<label class="ml-auto flex min-h-control items-center gap-1.5 pr-1 text-small text-text-muted pointer-coarse:min-h-11">
			<input class="size-icon-sm accent-accent" type="checkbox" aria-label="Show unreads only" bind:checked={filter.unreadOnly} />Unread only
		</label>
	</div>
</header>
{#if $triageError}<p class="px-2 py-1 text-small text-danger" role="alert">{$triageError}</p>{/if}
{#if !rows.length}
	<div class="overflow-y-auto px-3 py-4 text-small text-text-muted">
		{#if filter.type || filter.unreadOnly || filter.query || filter.scope !== 'All'}
			<p role="status">No matching notifications.</p>
			<button class="min-h-control font-medium text-text hover:underline" onclick={reset}>Clear filters</button>
		{:else}
			<p role="status">No activity in the last two weeks.</p>
		{/if}
	</div>
{:else}
	<div data-issue-scroll="inbox" bind:this={list} class="min-h-0 flex-1 overflow-y-auto px-1 pb-2 md:px-2">
		{#each rows as row, n (row.last.key)}
			{@const { last, unread, mention, group, folder } = row}
			{@const issue = $issues[last.key]}
			{@const until = folder === 'Snoozed' && $inboxTriage[last.key]?.snoozedUntil}
			{#if group && group !== rows[n - 1]?.group}<h2 class="px-2 pt-2 pb-1 text-tiny font-medium text-text-muted">{group}</h2>{/if}
			<div data-inbox-row={last.key} class="flex items-center rounded-md mouse-hover:bg-hover">
				<button class="flex min-h-control min-w-0 flex-1 items-start gap-2 rounded-md px-2 py-2 text-left" data-key={last.key} onclick={() => onselect(last.key)}>
					{#if show.includes('avatar')}
						{#if last.kind === 'failed'}<CircleX class="mt-0.5 size-5 shrink-0 text-danger" />
						{:else if last.kind === 'passed'}<CircleCheck class="mt-0.5 size-5 shrink-0 text-success" />
						{:else}<Avatar user={last.who} class="mt-0.5 size-5 text-tiny" />{/if}
					{/if}
					<span class="flex min-w-0 flex-1 flex-col gap-0.5">
						<span class="flex min-w-0 items-center gap-1.5 max-md:flex-wrap">
							{#if issue && show.includes('status')}<StatusIcon cat={issue.status.cat} name={issue.status.name} />{/if}
							{#if !issue || show.includes('key')}<span class="max-w-1/2 truncate text-text-muted tabular-nums">{last.key}</span>{/if}
							<span class="min-w-0 flex-1 truncate max-md:order-last max-md:basis-full {unread ? 'font-medium' : ''}">{issue?.summary ?? ''}</span>
							{#if mention}<AtSign class="size-icon-sm shrink-0 text-accent" aria-label="Unread mention" />{/if}
							{#if show.includes('time')}<span class="ml-auto shrink-0 text-small text-text-muted">{ago(last.at)}</span>{/if}
						</span>
						{#if show.includes('preview')}
							<span class="truncate text-small text-text-muted">
								{#if last.kind !== 'failed' && last.kind !== 'passed'}<span class="text-text">{last.who?.name ?? 'Someone'}</span>{/if}
								{VERB[last.kind]} {last.text}
							</span>
						{/if}
						{#if until}<span class="truncate text-small text-text-muted">Snoozed until {new Date(until).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })}</span>{/if}
					</span>
				</button>
				<div class="flex shrink-0 items-center max-md:flex-col">
					<button class={icon} aria-keyshortcuts="U" aria-label="Mark {last.key} {unread ? 'read' : 'unread'}" title={unread ? unread + ' unread · Mark read (U)' : 'Mark unread until reload (U)'} onclick={() => toggle(row)}>
						<span class="size-2 rounded-full {unread ? 'bg-accent' : 'border border-text-faint'}"></span>
					</button>
					{#if $canTriage}
						<button class={icon} aria-label="Inbox actions for {last.key}" aria-haspopup="dialog" aria-expanded={menu?.row.last.key === last.key} title="Inbox actions" disabled={!!saving}
							onclick={(e) => (menu = menu?.owner === e.currentTarget ? null : { owner: e.currentTarget, anchor: e.currentTarget.getBoundingClientRect(), row, before: $inboxTriage[last.key] ?? null })}>
							<Ellipsis class="size-icon-sm" />
						</button>
					{/if}
				</div>
			</div>
		{/each}
	</div>
{/if}

{#if menu}
	<Picker anchor={menu.anchor} owner={menu.owner} options={actions.map((id) => ({ id, label: labels[id], value: id }))} placeholder="Inbox actions for {menu.row.last.key}" onpick={triage} onclose={() => (menu = null)} />
{/if}

{#if display}
	<Popover anchor={display.anchor} owner={display.owner} label="Inbox display" class="w-80" onclose={() => (display = null)}>
		<Display />
	</Popover>
{/if}
