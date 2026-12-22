<script lang="ts">
	import { getAbortSignal, onMount, tick } from 'svelte';
	import ExternalLink from '@lucide/svelte/icons/external-link';
	import Plus from '@lucide/svelte/icons/plus';
	import RefreshCw from '@lucide/svelte/icons/refresh-cw';
	import Users from '@lucide/svelte/icons/users';
	import { Avatar } from '#lib/shared/components/avatar/index.ts';
	import { me } from '#lib/modules/session/model/index.ts';
	import { directoryUsers, notice } from '#lib/modules/issue/model/index.ts';
	import { changeSpaceMember, currentCloud, hasSpaceMember, loadSpaceAccess, loadSpaceRole, searchGroups, spaceAccessUrl,
		type SpaceAccessInfo, type SpaceMember, type SpaceRole } from '#lib/modules/views/model/index.ts';
	import type { View } from '#lib/shared/jira/api.ts';

	let { space }: { space: View } = $props();
	const key = $derived(space.id.slice(2));
	const account = me.get();
	const control = 'inline-flex min-h-control items-center justify-center gap-1.5 rounded-md px-2 text-control hover:bg-hover pointer-coarse:min-h-11 disabled:opacity-50';
	const input = 'min-h-control min-w-0 flex-1 truncate rounded-md border bg-card px-2 text-ui text-text pointer-coarse:min-h-11';
	let info = $state.raw<SpaceAccessInfo>();
	let role = $state.raw<SpaceRole>();
	let selected = $state(0);
	let loading = $state(false);
	let saving = $state(false);
	let problem = $state('');
	let message = $state('');
	let adding = $state(false);
	let target = $state.raw<SpaceMember>();
	let filter = $state('');
	let query = $state('');
	let results = $state.raw<SpaceMember[]>([]);
	let hint = $state('');
	let search = $state<HTMLInputElement>();
	let cancel = $state<HTMLButtonElement>();
	let picker = $state<HTMLSelectElement>();
	let mounted = false;
	const members = $derived(role?.members.filter((m) => m.label.toLowerCase().includes(filter.trim().toLowerCase())) ?? []);
	const url = $derived(spaceAccessUrl(account?.site ?? '', key, info));

	onMount(() => {
		mounted = true;
		if (currentCloud(account)) void load();
		return () => { mounted = false; };
	});

	function reset() {
		adding = false;
		target = undefined;
		filter = query = '';
	}

	async function load(id?: number) {
		if (!account || !currentCloud(account) || loading || saving) return;
		loading = true;
		message = problem = '';
		reset();
		role = undefined;
		try {
			if (!id) {
				info = undefined;
				info = await loadSpaceAccess(account, key);
			}
			selected = id ?? info?.roles?.[0]?.id ?? 0;
			if (selected && info && mounted) role = await loadSpaceRole(account, info, selected);
		} catch {
			problem = 'Could not load space access. Refresh or check your permissions in Jira.';
		} finally {
			loading = false;
		}
	}

	$effect(() => {
		const q = query.trim(), forRole = role;
		results = [];
		hint = 'Type at least two characters';
		if (!adding || target || !forRole || q.length < 2 || !currentCloud(account)) return;
		hint = 'Searching Jira…';
		const signal = getAbortSignal();
		const timer = setTimeout(async () => {
			const [users, groups] = await Promise.allSettled([directoryUsers(q), searchGroups(q)]);
			if (signal.aborted || !currentCloud(account)) return;
			const found: SpaceMember[] = [];
			if (users.status === 'fulfilled') for (const u of users.value)
				found.push({ type: 'user', id: u.id, label: u.name, avatar: u.avatar });
			if (groups.status === 'fulfilled') for (const g of groups.value)
				found.push({ type: 'group', id: g.id, label: g.label });
			results = found.filter((m) => !hasSpaceMember(forRole, m));
			hint = users.status === 'rejected' || groups.status === 'rejected' ? 'Some results are unavailable. Check directory access in Jira.'
				: results.length ? '' : 'No new people or groups found';
		}, 220);
		return () => clearTimeout(timer);
	});

	async function choose(member?: SpaceMember) {
		message = '';
		target = member;
		if (!member) adding = true;
		await tick();
		if (member) cancel?.focus();
		else search?.focus();
	}

	async function save() {
		if (!account || !info || !role || !target || saving || !currentCloud(account)) return;
		saving = true;
		try {
			const result = await changeSpaceMember(account, info, role, target, adding);
			message = target.label + (adding ? ' is now in ' : ' is no longer in ') + result.role.name + '.';
			info = result.space;
			role = result.role;
		} catch (e) {
			problem = e instanceof Error ? e.message : 'Check space access in Jira before retrying.';
			role = info = undefined;
		} finally {
			saving = false;
			reset();
			if (!mounted && currentCloud(account)) notice.set(key + ' · ' + (problem || message));
			else if (mounted) {
				await tick();
				picker?.focus({ preventScroll: true });
			}
		}
	}
</script>

{#snippet person(m: SpaceMember)}
	{#if m.type === 'group'}<Users class="size-icon shrink-0 text-text-muted" />
	{:else}<Avatar user={{ id: m.id, name: m.label, avatar: m.avatar }} />{/if}
	<span class="min-w-0 flex-1 truncate" title={m.label}>{m.label}</span>
	<span class="text-small text-text-muted">{m.type === 'group' ? 'Group' : 'Person'}</span>
{/snippet}

<section aria-label="Space access" class="flex min-h-0 flex-col gap-2 text-small">
	{#if $me?.kind !== 'cloud' || !currentCloud(account)}
		<p class="text-text-muted">Manage access in Jira. In-app role management requires Jira Cloud.</p>
		<a class="{control} self-start text-link" href={url} target="_blank" rel="noreferrer">Open space in Jira <ExternalLink class="size-icon-sm" /></a>
	{:else if target && role}
		<h3 class="font-medium text-ui">{adding ? 'Add to' : 'Remove from'} {role.name}?</h3>
		<div class="flex min-w-0 items-center gap-2">{@render person(target)}</div>
		<p class="wrap-anywhere text-text-muted">{space.name} · {key}</p>
		{#if target.type === 'user'}<p class="wrap-anywhere text-text-muted">Account ID · {target.id}</p>{/if}
		{#if role.admin && adding}<p class="font-medium">This role grants space administration.</p>{/if}
		{#if target.type === 'group'}<p>This affects everyone in the group.</p>{/if}
		<p class="text-text-muted">{adding ? 'Members receive the permissions Jira assigns to this role.' : 'Other roles, groups and space permissions still apply.'}</p>
		{#if !adding && (target.id === account?.user.id || target.type === 'group')}<p>You may lose access to this space.</p>{/if}
		<div class="flex justify-end gap-1">
			<button bind:this={cancel} class={control} disabled={saving} onclick={reset}>Cancel</button>
			<button class="{control} border font-medium {adding ? 'text-link' : 'text-danger'}" disabled={saving} onclick={save}>
				{saving ? 'Checking Jira…' : adding ? 'Add to role' : 'Remove from role'}
			</button>
		</div>
	{:else if adding && role}
		<div class="flex items-center justify-between gap-2">
			<h3 class="truncate font-medium text-ui">Add to {role.name}</h3>
			<button class={control} onclick={reset}>Cancel</button>
		</div>
		<input bind:this={search} type="search" class="{input} shrink-0" aria-label="Find people or groups" placeholder="Find people or groups…" bind:value={query} />
		{#if hint}<p role="status" class="text-text-muted">{hint}</p>{/if}
		<div class="flex flex-col">
			{#each results as m (m.type + m.id)}
				<button class="{control} w-full text-left" onclick={() => choose(m)}>{@render person(m)}</button>
			{/each}
		</div>
	{:else}
		<div class="flex items-center gap-1">
			<h3 class="mr-auto font-medium text-ui">Access</h3>
			{#if info && info.management !== 'unknown'}<span class="text-text-muted">{info.management === 'team' ? 'Team-managed' : 'Company-managed'}</span>{/if}
			<button class={control} aria-label="Refresh space access" disabled={loading} onclick={() => load()}><RefreshCw class="size-icon-sm" /></button>
		</div>
		{#if problem}<p role="alert" class="wrap-anywhere text-danger">{problem}</p>{/if}
		{#if info?.management === 'company'}
			{#if info.scheme}
				<details>
					<summary class="cursor-pointer wrap-anywhere">Browse access · {info.scheme.name}</summary>
					<ul class="mt-1 flex flex-col gap-1 text-text-muted">
						{#each info.scheme.browse ?? [] as entry}
							<li class="wrap-anywhere">{entry}</li>
						{:else}<li>Check who can browse this space in Jira.</li>{/each}
					</ul>
				</details>
			{:else}<p class="text-text-muted">The Jira permission scheme controls who can browse this space.</p>{/if}
		{:else if info?.management === 'team'}
			<p class="text-text-muted">Check or change general access in Jira under Space settings → Access. Roles can grant additional permissions.</p>
		{/if}
		<a class="inline-flex min-h-control items-center gap-1.5 self-start text-link hover:underline pointer-coarse:min-h-11" href={url} target="_blank" rel="noreferrer">
			{info?.management === 'company' ? 'Permissions in Jira' : info?.management === 'team' ? 'Access in Jira' : 'Open space in Jira'} <ExternalLink class="size-icon-sm" />
		</a>
		{#if info && !info.admin}
			<p class="text-text-muted">{info.admin === false ? 'Ask a space or Jira admin to manage people and groups.' : 'Jira could not confirm your admin permissions.'}</p>
		{:else if info?.roles?.length}
			<div class="flex flex-col gap-1 border-t pt-2">
				<label for="space-role" class="font-medium">People and groups by role</label>
				<div class="flex items-center gap-1">
					<select id="space-role" bind:this={picker} class={input} aria-label="Space role" value={selected} disabled={loading} onchange={(e) => load(Number(e.currentTarget.value))}>
						{#each info.roles as r (r.id)}<option value={r.id}>{r.name}</option>{/each}
					</select>
					{#if role?.editable}<button class="{control} text-link" aria-label="Add person or group" onclick={() => choose()}><Plus class="size-icon-sm" />Add</button>{/if}
				</div>
			</div>
			{#if message}<p role="status" class="wrap-anywhere text-text-muted">{message}</p>{/if}
			{#if role}
				{#if !role.editable || role.incomplete}<p class="text-text-muted">Some members or changes are only available in Jira.</p>{/if}
				{#if role.members.length > 8}<input class="{input} shrink-0" type="search" aria-label="Filter members" placeholder="Filter members…" bind:value={filter} />{/if}
				<ul>
					{#each members as m (m.type + m.id)}
						<li class="flex min-h-row min-w-0 items-center gap-2 text-ui">
							{@render person(m)}
							{#if role.editable}
								<button class="{control} text-text-muted hover:text-danger" aria-label="Remove {m.label}" onclick={() => choose(m)}>Remove</button>
							{/if}
						</li>
					{:else}
						<li class="text-text-muted">{filter ? 'No matching members' : 'No direct people or groups to display'}</li>
					{/each}
				</ul>
			{/if}
		{:else if info}<p class="text-text-muted">No roles available here. Check space settings in Jira.</p>{/if}
		{#if loading}<p class="text-text-muted" role="status">Loading access…</p>{/if}
	{/if}
</section>
