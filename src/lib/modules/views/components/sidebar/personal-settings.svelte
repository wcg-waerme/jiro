<script lang="ts">
	import { onMount } from 'svelte';
	import ArrowDownUp from '@lucide/svelte/icons/arrow-down-up';
	import Bell from '@lucide/svelte/icons/bell';
	import X from '@lucide/svelte/icons/x';
	import { personalSync } from '#lib/shared/cache-policy.ts';
	import { SettingsStatus } from '#lib/modules/views/components/settings-status/index.ts';
	import { InboxOptions } from '#lib/modules/views/components/inbox-list/index.ts';
	import { RECENT_LIMIT, SECTIONS, SORTS, setSidebarSort, sidebarSettings, sortOf, type Sort } from '#lib/modules/views/model/index.ts';

	import Layers from '@lucide/svelte/icons/layers';
	import UserRound from '@lucide/svelte/icons/user-round';
	import Building from '@lucide/svelte/icons/building-2';
	import { knownSpaces } from '#lib/modules/views/model/index.ts';
	import { SpaceAccess } from '#lib/modules/views/components/space-access/index.ts';
	import { me } from '#lib/modules/session/model/index.ts';
	import { AtlassianUpgrade } from '#lib/modules/session/components/atlassian-upgrade/index.ts';
	import { Avatar } from '#lib/shared/components/avatar/index.ts';
	import { ProjectIcon } from '#lib/shared/components/project-icon/index.ts';

	let { owner, onclose, initialSpace = '' }: { owner: HTMLButtonElement; onclose: () => void; initialSpace?: string } = $props();
	const sections = [
		{ name: 'Sidebar', Icon: ArrowDownUp, group: 'Personal' },
		{ name: 'Inbox', Icon: Bell, group: 'Personal' },
		{ name: 'Account', Icon: UserRound, group: 'Personal' },
		{ name: 'General', Icon: Building, group: 'Workspace' },
		{ name: 'Spaces', Icon: Layers, group: 'Workspace' }
	] as const;
	let tab = $state<typeof sections[number]['name']>('Sidebar');
	let selected = $state('');
	let dialog: HTMLDialogElement;
	const spaces = $derived([...$knownSpaces].sort((a,b) => a.name.localeCompare(b.name)));
	const space = $derived(selected ? spaces.find((s) => s.id === selected) : spaces[0]);
	const synced = $derived($personalSync && $me?.oauth);
	const used = $derived(SECTIONS.some((section) => sortOf(section, $sidebarSettings) === 'used'));
	const changed = $derived(SECTIONS.some((section) => sortOf(section, $sidebarSettings) === 'changed'));

	onMount(() => {
		if (initialSpace) {
			selected = initialSpace;
			tab = 'Spaces';
		}
		dialog.showModal();
		return () => owner.focus({ preventScroll: true });
	});
</script>

<dialog bind:this={dialog} onclose={onclose} aria-label="Personal settings"
	class="m-auto h-[min(34rem,88dvh)] w-[min(48rem,90vw)] overflow-hidden rounded-xl border bg-card text-text shadow-xl backdrop:bg-black/50 max-md:m-0 max-md:h-dvh max-md:max-h-none max-md:w-full max-md:max-w-none max-md:rounded-none max-md:border-0 max-md:pt-(--action-inset-top) max-md:pr-(--action-inset-right) max-md:pb-(--page-bottom) max-md:pl-(--safe-area-left)">
	<div class="flex h-full flex-col md:flex-row">
		<div class="flex flex-col gap-1 bg-sidebar p-2 md:w-44 md:shrink-0 md:gap-4 md:overflow-y-auto md:border-r md:p-3">
			<div class="flex items-center justify-between pl-2">
				<h2 class="font-semibold">Settings</h2>
				<button class="grid size-control place-items-center rounded-md text-text-muted hover:bg-hover pointer-coarse:size-11" aria-label="Close settings" onclick={() => dialog.close()}><X class="size-icon" /></button>
			</div>
			<div class="flex gap-0.5 max-md:overflow-x-auto md:flex-col">
				{#each sections as { name, Icon, group }, n (name)}
					{#if sections[n-1]?.group !== group}
						<p class="px-2 py-1 text-small font-medium text-text-faint max-md:hidden {n ? 'mt-4' : ''}">{group}</p>
					{/if}
					<button class="flex min-h-control items-center gap-2 rounded-md p-2 text-small max-md:min-w-0 max-md:flex-1 max-md:flex-col max-md:gap-1 max-md:px-0.5 max-md:text-tiny pointer-coarse:min-h-11 {tab === name ? 'bg-selected font-medium' : 'text-text-muted hover:bg-hover'}"
						aria-label={name === 'Inbox' ? 'Inbox settings' : name} aria-pressed={tab === name} onclick={() => tab = name}>
						<Icon class="size-icon-sm shrink-0" />{name}
					</button>
				{/each}
			</div>
		</div>
		{#key tab}
			<div class="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain p-2 md:p-5">
				<h3 class="mx-3 mb-2 border-b py-2 font-semibold">{tab === 'General' ? 'Workspace' : tab}</h3>
				{#if tab === 'Account' && $me}
					<div class="space-y-4 p-3">
						<div class="flex items-center gap-2"><Avatar user={$me.user} /><span class="truncate">{$me.user.name}</span></div>
						<div class="text-small text-text-muted">Signed in with {$me.oauth ? 'Atlassian (OAuth)' : 'an API token'}</div>
						<AtlassianUpgrade />
					</div>
				{:else if tab === 'General' && $me}
					<div class="flex flex-col gap-3 p-3">
						<a href={$me.site} target="_blank" rel="noopener noreferrer" class="truncate text-link hover:underline">{new URL($me.site).hostname}</a>
						<p class="text-small text-text-muted">Jira controls access to this workspace. Manage people and groups in each Space. Open Share on a view to change who can use it.</p>
						<button class="min-h-control self-start rounded-md border px-3 hover:bg-hover pointer-coarse:min-h-11" onclick={() => tab = 'Spaces'}>Manage Space access</button>
					</div>
				{:else if tab === 'Spaces'}
					<div class="flex min-w-0 flex-col gap-3 p-3">
						{#if spaces.length}
							<div class="flex items-center gap-2">
								{#if space}<ProjectIcon avatar={space.avatar} name={space.name} />{/if}
								<select class="h-control min-w-0 flex-1 truncate rounded-md border bg-card px-2 pointer-coarse:min-h-11" aria-label="Space" value={space?.id ?? ''} onchange={(e) => selected = e.currentTarget.value}>
									{#if !space}<option value="" disabled>Choose a Space</option>{/if}
									{#each spaces as v (v.id)}<option value={v.id}>{v.name} · {v.id.slice(2)}</option>{/each}
								</select>
							</div>
							{#if space}{#key space.id}<SpaceAccess {space} />{/key}{/if}
						{:else}<p class="text-text-muted">No Spaces available.</p>{/if}
					</div>
				{:else if tab === 'Inbox'}
					<InboxOptions />
				{:else}
					<div class="flex flex-col gap-2 px-3 py-2">
						{#each SECTIONS as section (section)}
							<label class="flex min-h-control items-center justify-between gap-2 text-text-muted">
								{section}
								<select class="h-control w-44 max-w-[63%] truncate rounded-md border bg-card pl-2 text-text hover:bg-hover pointer-coarse:min-h-11"
									aria-label="Sort {section}" value={sortOf(section, $sidebarSettings)} onchange={(e) => setSidebarSort(section, e.currentTarget.value as Sort)}>
									{#each Object.entries(SORTS) as [id, label] (id)}
										<option value={id}>{label}</option>
									{/each}
								</select>
							</label>
						{/each}
						<div class="flex flex-col gap-1 text-small text-text-muted">
							<p>In Personal order, drag items or use Move up and Move down. Switching sorts keeps your order for later.</p>
							{#if used}<p>Recently used remembers the last {RECENT_LIMIT} destinations.</p>{/if}
							{#if changed}<p>Recently changed uses the latest issue updates loaded on this device.</p>{/if}
						</div>
						<div class="border-t pt-2">
							<SettingsStatus saved={synced ? 'Jiro syncs your private order, favorites and Inbox across devices. Drafts stay on this device.' : undefined} />
						</div>
					</div>
				{/if}
			</div>
		{/key}
	</div>
</dialog>
