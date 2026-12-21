<script lang="ts">
	import { onMount } from 'svelte';
	import ArrowDownUp from '@lucide/svelte/icons/arrow-down-up';
	import Bell from '@lucide/svelte/icons/bell';
	import X from '@lucide/svelte/icons/x';
	import { Popover } from '#lib/shared/components/popover/index.ts';
	import { SettingsStatus } from '#lib/modules/views/components/settings-status/index.ts';
	import { InboxOptions } from '#lib/modules/views/components/inbox-list/index.ts';
	import { RECENT_LIMIT, SECTIONS, SORTS, setSidebarSort, sidebarSettings, sortOf, type Sort } from '#lib/modules/views/model/index.ts';

	let { owner, onclose }: { owner: HTMLButtonElement; onclose: () => void } = $props();
	const anchor = $derived(owner.getBoundingClientRect());
	let inbox = $state(false);
	let first = $state<HTMLSelectElement>();
	let popover = $state<{ close: () => void }>();
	const used = $derived(SECTIONS.some((section) => sortOf(section, $sidebarSettings) === 'used'));
	const changed = $derived(SECTIONS.some((section) => sortOf(section, $sidebarSettings) === 'changed'));
	const tab = 'flex min-h-control flex-1 items-center justify-center gap-1.5 rounded-md pointer-coarse:min-h-11';

	onMount(() => {
		if (!matchMedia('(pointer: coarse)').matches) first?.focus({ preventScroll: true });
	});
	function focusTarget(el: HTMLSelectElement, target: boolean) {
		if (target) first = el;
	}
	function finish() {
		popover?.close();
		owner.focus({ preventScroll: true });
	}
	function keydown(event: KeyboardEvent) {
		if (event.key !== 'Escape' || event.defaultPrevented) return;
		event.preventDefault();
		finish();
	}
</script>

<svelte:document onkeydown={keydown} />

<Popover bind:this={popover} {owner} {anchor} label="Personal settings" class="w-80" {onclose}>
	{#snippet head()}
		<div class="px-3 pt-2 pb-1">
			<div class="mb-1 flex items-center justify-between">
				<h2 class="font-semibold">Personal settings</h2>
				<button class="grid size-control place-items-center rounded-md text-text-muted hover:bg-hover pointer-coarse:size-11" aria-label="Close settings" onclick={finish}><X class="size-icon" /></button>
			</div>
			<div class="flex gap-0.5 rounded-lg bg-column p-0.5 text-small">
				<button class="{tab} {inbox ? 'text-text-muted hover:bg-hover' : 'bg-selected font-medium'}" aria-pressed={!inbox} onclick={() => (inbox = false)}><ArrowDownUp class="size-icon-sm" />Sidebar</button>
				<button class="{tab} {inbox ? 'bg-selected font-medium' : 'text-text-muted hover:bg-hover'}" aria-label="Inbox settings" aria-pressed={inbox} onclick={() => (inbox = true)}><Bell class="size-icon-sm" />Inbox</button>
			</div>
		</div>
	{/snippet}
	{#if inbox}
		<InboxOptions />
	{:else}
		<div class="flex flex-col gap-2 px-3 py-2 md:max-h-[calc(100dvh-12rem)] md:overflow-y-auto">
			{#each SECTIONS as section (section)}
				<label class="flex min-h-control items-center justify-between gap-2 text-text-muted">
					{section}
					<select class="h-control w-44 max-w-[63%] truncate rounded-md border bg-card pl-2 text-text hover:bg-hover pointer-coarse:min-h-11"
						aria-label="Sort {section}" value={sortOf(section, $sidebarSettings)} onchange={(e) => setSidebarSort(section, e.currentTarget.value as Sort)}
						use:focusTarget={section === 'Favorites'}>
						{#each Object.entries(SORTS) as [id, label] (id)}
							{#if id !== 'personal' || section === 'Favorites'}<option value={id}>{label}</option>{/if}
						{/each}
					</select>
				</label>
			{/each}
			<div class="flex flex-col gap-1 text-small text-text-muted">
				{#if sortOf('Favorites', $sidebarSettings) === 'personal'}<p>Drag favorites and folders to arrange them.</p>{/if}
				{#if used}<p>Recently used remembers the last {RECENT_LIMIT} destinations.</p>{/if}
				{#if changed}<p>Recently changed uses the latest issue updates loaded on this device.</p>{/if}
			</div>
			<div class="border-t pt-2"><SettingsStatus /></div>
		</div>
	{/if}
</Popover>
