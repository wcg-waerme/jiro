<script lang="ts">
	import Plus from '@lucide/svelte/icons/plus';
	import Command from '@lucide/svelte/icons/command';
	import Settings from '@lucide/svelte/icons/settings';
	import Bell from '@lucide/svelte/icons/bell';
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import Check from '@lucide/svelte/icons/check';
	import LogOut from '@lucide/svelte/icons/log-out';
	import SquarePen from '@lucide/svelte/icons/square-pen';
	import { accounts, error, me, offline } from '#lib/modules/session/model/index.ts';
	import { PolicyLinks } from '#lib/modules/session/components/policy-links/index.ts';
	import { switchTo } from '#lib/modules/app/model/index.ts';
	import { Avatar } from '#lib/shared/components/avatar/index.ts';
	import { INBOX, unreadInbox } from '#lib/modules/views/model/index.ts';

	let { current, onpick, onsearch, onnew, compact, hasTabs, onsignout, onsettings }: {
		current: string;
		onpick: (id: string) => void;
		onsearch: () => void;
		onnew: () => void;
		compact: boolean;
		hasTabs: boolean;
		onsignout: () => void;
		onsettings: (settings: { owner: HTMLButtonElement; initialSpace: string } | null) => void;
	} = $props();

	// the site's first label names the workspace, as Atlassian does: acme.atlassian.net is "acme"
	const host = (site: string) => new URL(site).hostname.split('.')[0];
	const workspace = $derived($me ? host($me.site) : '');
	let nameWidth = $state(0);
	let nameRoom = $state(0);

	let workspaceButton: HTMLButtonElement;
	export function openSettings(initialSpace = '') {
		document.getElementById('workspace')?.hidePopover();
		onsettings({ owner: workspaceButton, initialSpace });
	}
</script>

<!-- the head stays while the views scroll under it -->
<div class="rail-head sticky top-0 z-10 flex h-12 shrink-0 items-center gap-1 bg-sidebar [anchor-name:--sidebar-head]">
	<button bind:this={workspaceButton} onclick={() => onsettings(null)} class="flex h-control min-w-0 items-center gap-2 rounded-md px-2 hover:bg-hover [anchor-name:--workspace]" popovertarget="workspace" aria-label={workspace} title={$offline ? `Offline, showing the cache: ${$error}` : $error ? `Jira refused: ${$error}` : $me?.site}>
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
			<button class="flex h-control w-full items-center gap-2 rounded-inner px-2 text-left hover:bg-hover pointer-coarse:min-h-11" aria-haspopup="dialog" onclick={() => openSettings()}><Settings class="size-icon-sm text-text-muted" />Personal settings</button>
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
		<PolicyLinks />
	</div>
{/if}
