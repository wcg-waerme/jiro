<script lang="ts">
	import { getAbortSignal, onMount, untrack } from 'svelte';
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import X from '@lucide/svelte/icons/x';
	import Users from '@lucide/svelte/icons/users';
	import { me } from '#lib/modules/session/model/index.ts';
	import { directoryUsers } from '#lib/modules/issue/model/index.ts';
	import { Avatar } from '#lib/shared/components/avatar/index.ts';
	import { Picker } from '#lib/shared/components/picker/index.ts';
	import { Popover } from '#lib/shared/components/popover/index.ts';
	import { ProjectIcon } from '#lib/shared/components/project-icon/index.ts';
	import type { Box } from '#lib/shared/helpers/ui.ts';
	import type { View } from '#lib/shared/jira/api.ts';
	import { symbols, sharingScope, type SymbolName, type SharePermission } from '#lib/shared/jira/team-view.ts';
	import {
		audienceOf, canGrantEdit, canRevoke, catalog, currentCloud, grantAccess, includesAudience, loadSharing,
		permissionName, refreshTeamViews, revokeAccess, searchGroups, teamCatalog, updateTeamView, type Access, type Audience
	} from '#lib/modules/views/model/index.ts';
	import { viewIcons } from './icons.ts';

	let { view, anchor, owner, onclose }: { view: View; anchor: Box; owner?: Element; onclose: () => void } = $props();
	const account = me.get();
	const initial = untrack(() => teamCatalog.get()[view.id]);
	let access = $state.raw<Access>();
	let choice = $state<SymbolName>(initial?.symbol ?? 'People');
	let popover = $state<{ close: () => void }>();
	let busy = $state(false);
	let error = $state('');
	const scope = $derived(access && sharingScope(access));
	const owns = $derived(!!account && !!account.user.id && access?.owner?.accountId === account.user.id);

	onMount(() => {
		if (!account) return onclose();
		loadSharing(account, view.id).then((f) => access = f, () => error = 'Could not load access from Jira. Reopen this view to try again.');
	});

	let choosing = $state(false);
	let query = $state('');
	let matches = $state.raw<Audience[]>([]);
	let empty = $state('');
	let target = $state.raw<Audience>();
	let level = $state<'viewer' | 'editor'>('viewer');
	let managing = $state.raw<{ grant: SharePermission; edit: boolean }>();
	const manageable = $derived(owns && (scope === 'Private' || scope === 'Shared'));

	function promote(grant: SharePermission) {
		const audience = audienceOf(grant);
		return audience && access && canGrantEdit(access) && !includesAudience({ ...access, sharePermissions: [] }, audience);
	}

	const spaces = $derived<Audience[]>(($catalog?.projects ?? []).flatMap((p) => p.id && /^\d+$/.test(p.id)
		? [{ type: 'project', id: p.id, label: p.name + ' (' + p.key + ')', avatar: p.avatar }] : []));
	const options = $derived([...spaces, ...matches].filter((v) => access && !includesAudience(access, v))
		.map((value) => ({ id: value.type + value.id, label: value.label, value })));

	$effect(() => {
		const q = query.trim();
		matches = [];
		empty = 'Type to find people or groups';
		if (!choosing || !q || !currentCloud(account)) return;
		empty = 'Searching Jira…';
		const signal = getAbortSignal();
		const timer = setTimeout(async () => {
			const [groups, users] = await Promise.allSettled([searchGroups(q), q.length > 1 ? directoryUsers(q) : []]);
			if (signal.aborted || !currentCloud(account)) return;
			const people: Audience[] = users.status === 'fulfilled' ? users.value
				.filter((u) => u.id !== account?.user.id)
				.map((u) => ({ type: 'user', id: u.id, label: u.name, avatar: u.avatar })) : [];
			matches = [...people, ...(groups.status === 'fulfilled' ? groups.value : [])];
			empty = groups.status === 'rejected' ? 'Jira group search unavailable. Check your directory permissions.'
				: users.status === 'rejected' ? 'Jira user search unavailable. Check your directory permissions.'
				: 'No new people, spaces or groups found';
		}, 200);
		return () => clearTimeout(timer);
	});

	function keydown(event: KeyboardEvent) {
		if (event.key !== 'Escape' || event.defaultPrevented || choosing) return;
		event.preventDefault();
		popover?.close();
	}

	async function save(icon?: SymbolName | null, upgrade = false) {
		if (!account || !currentCloud(account) || !access || !owns || busy) return;
		busy = true;
		error = '';
		try {
			if (icon !== undefined) {
				await updateTeamView(view.id, initial?.revision ?? null, icon);
				popover?.close();
				return;
			}
			if (managing) {
				const { grant, edit } = managing;
				access = upgrade
					? await grantAccess(account, access, audienceOf(grant)!, true)
					: await revokeAccess(account, access, grant, edit);
				managing = undefined;
			} else if (target) {
				access = await grantAccess(account, access, target, level === 'editor');
				target = undefined;
			}
			if (account.oauth) void refreshTeamViews();
		} catch (e) {
			error = (e as Error).message;
			// Don't offer another write against a stale or unconfirmed permission list.
			if (icon === undefined) access = undefined;
		} finally {
			busy = false;
		}
	}
</script>

<svelte:document onkeydown={keydown} />

{#if choosing}
	<Picker {anchor} {owner} {options} {empty} placeholder="People, spaces or groups…" onquery={(q) => query = q}
		onpick={(v) => { target = v; level = 'viewer'; managing = undefined; }} onback={() => choosing = false} onclose={() => choosing = false}>
		{#snippet icon(v: Audience)}
			{#if v.type === 'project'}<ProjectIcon name={v.label} avatar={v.avatar} />
			{:else if v.type === 'user'}<Avatar user={{ id: v.id, name: v.label, avatar: v.avatar }} />
			{:else}<Users class="size-icon-sm shrink-0" />{/if}
		{/snippet}
		{#snippet trail(v: Audience)}<span class="text-small text-text-faint">{v.type === 'project' ? 'Space' : v.type === 'user' ? 'Person' : 'Group'}</span>{/snippet}
	</Picker>
{:else}
	<Popover bind:this={popover} {anchor} {owner} label="Share view" class="w-80" {onclose}>
		{#snippet head()}
			<div class="flex items-center justify-between gap-2 pl-3 pr-1 pt-1">
				<h2 class="truncate font-medium" title={access?.name ?? view.name}>{access?.name ?? view.name}</h2>
				<button class="grid size-control shrink-0 place-items-center rounded-md text-text-muted hover:bg-hover" aria-label="Close sharing" onclick={() => popover?.close()}><X class="size-icon" /></button>
			</div>
		{/snippet}
		<div class="flex max-h-[75dvh] flex-col gap-3 overflow-y-auto p-3 text-small max-md:max-h-none max-md:overflow-visible">
			{#if access}
				<div class="flex flex-col gap-1.5" aria-live="polite">
					<div class="flex items-center justify-between gap-2"><span class="font-medium">Jira access</span><span class="text-text-muted">{scope ?? 'Check in Jira'}</span></div>
					{@render row(access.owner?.displayName ?? (owns ? 'You' : 'Jira user'), 'Owner')}
					{#each access.editPermissions ?? [] as p}
						{@render row(permissionName(p), 'Can edit', p, true)}
					{/each}
					{#each access.sharePermissions as p}
						{@render row(permissionName(p), 'Can view', p)}
					{/each}
				</div>
				{#if manageable && managing}
					{@const grant = managing.grant}
					<div class="flex flex-col gap-2 rounded-lg border p-3">
						<div class="flex items-center justify-between gap-2">
							<span class="font-medium wrap-anywhere">{permissionName(grant)}</span>
							<button class="min-h-control shrink-0 text-text-muted" disabled={busy} onclick={() => managing = undefined}>Cancel</button>
						</div>
						{#if grant.user?.accountId}<span class="wrap-anywhere text-text-muted">Account ID · {grant.user.accountId}</span>{/if}
						{#if !managing.edit && promote(grant)}
							<p class="text-text-muted">An editor can change the Jira filter for everyone who uses it.</p>
							<button class="min-h-control rounded-lg border px-3 font-medium hover:bg-hover" disabled={busy} onclick={() => save(undefined, true)}>Grant edit access</button>
						{/if}
						{#if canRevoke(access, grant)}
							<p class="text-text-muted">Remove only this permission. Other grants may still give access.</p>
							<button class="min-h-control rounded-lg border px-3 font-medium text-danger hover:bg-hover" disabled={busy} onclick={() => save()}>Remove {managing.edit ? 'edit' : 'read'} access</button>
						{/if}
					</div>
				{:else if manageable}
					<p class="text-text-muted">Share the saved query. Everyone sees only the issues they can access.</p>
					<details>
						<summary class="cursor-pointer text-text-muted">Saved JQL</summary>
						<code class="block wrap-anywhere pt-1">{access.jql}</code>
					</details>
					<button class="min-h-control rounded-lg border px-3 text-left wrap-anywhere hover:bg-hover" disabled={busy}
						onclick={() => { query = ''; choosing = true; }}>
						{target ? (target.type === 'project' ? 'Everyone in space · ' : target.type === 'user' ? 'Person · ' : 'Group · ') + target.label : 'Add a person, space or group…'}
					</button>
					{#if target}
						{#if target.type === 'user'}<span class="wrap-anywhere text-text-muted">Account ID · {target.id}</span>{/if}
						{#if canGrantEdit(access)}
							<label class="flex items-center justify-between gap-2">
								Access level
								<select class="h-control rounded-md border bg-card px-2 text-text" bind:value={level} disabled={busy}>
									<option value="viewer">Can view</option>
									<option value="editor">Can edit</option>
								</select>
							</label>
							{#if level === 'editor'}<p class="text-text-muted">An editor can change the Jira filter for everyone who uses it.</p>{/if}
						{:else}
							<p class="text-text-muted">Jira did not return an editable list of editors. Only read access can be added here.</p>
						{/if}
						<div class="flex items-center justify-between gap-2">
							<button class="min-h-control text-text-muted" disabled={busy} onclick={() => target = undefined}>Cancel</button>
							<button class="min-h-control rounded-lg bg-accent px-3 text-on-accent disabled:opacity-50" disabled={busy} onclick={() => save()}>{level === 'editor' ? 'Share with edit access' : 'Share read-only'}</button>
						</div>
					{/if}
				{:else if !owns}
					<p class="text-text-muted">Only the owner can share this view.</p>
				{/if}
				{#if account?.oauth && owns && scope === 'Shared' && !target && !managing}
					<div class="flex flex-col gap-2 border-t pt-3">
						<h3 class="font-medium">Sidebar</h3>
						<p class="text-text-muted">Show this view and icon for everyone with access. Jira permissions and favorites stay unchanged.</p>
						<div class="grid grid-cols-6 gap-1">
							{#each symbols as name}
								{@const Icon = viewIcons[name]}
								<button class="grid min-h-11 place-items-center rounded-lg hover:bg-hover aria-pressed:bg-selected" aria-label={name} aria-pressed={name === choice} disabled={busy} onclick={() => choice = name}>
									<Icon class="size-icon" />
								</button>
							{/each}
						</div>
						<div class="flex items-center justify-end gap-2">
							{#if initial?.symbol}
								<button class="mr-auto min-h-control text-danger" disabled={busy} onclick={() => save(null)}>Remove from sidebars</button>
							{/if}
							<button class="min-h-control rounded-lg bg-accent px-3 text-on-accent disabled:opacity-50" disabled={busy || initial?.symbol === choice} onclick={() => save(choice)}>{initial?.symbol ? 'Save icon' : 'Show in sidebars'}</button>
						</div>
					</div>
				{/if}
			{:else if !error}
				<p class="text-text-muted">Checking Jira access…</p>
			{/if}
			{#if error}<p role="alert" class="text-danger">{error}</p>{/if}
		</div>
	</Popover>
{/if}

{#snippet row(label: string, right: string, grant?: SharePermission, edit = false)}
	<div class="flex items-baseline justify-between gap-2">
		<span class="wrap-anywhere">{label}</span>
		{#if grant && manageable && access && (canRevoke(access, grant) || (!edit && promote(grant)))}
			<button class="flex min-h-control shrink-0 items-center gap-1 rounded-md px-1 text-text-muted hover:bg-hover aria-pressed:bg-selected"
				aria-label="Manage {label} · {right}" disabled={busy} aria-pressed={managing?.grant === grant}
				onclick={() => { managing = managing?.grant === grant ? undefined : { grant, edit }; target = undefined; }}>
				{right}<ChevronDown class="size-icon-sm" />
			</button>
		{:else}
			<span class="shrink-0 text-text-muted">{right}</span>
		{/if}
	</div>
{/snippet}
