<script lang="ts">
	import { tick } from 'svelte';
	import { page } from '$app/state';
	import LockKeyhole from '@lucide/svelte/icons/lock-keyhole';
	import Shield from '@lucide/svelte/icons/shield';
	import ExternalLink from '@lucide/svelte/icons/external-link';
	import X from '@lucide/svelte/icons/x';
	import { Popover } from '#lib/shared/components/popover/index.ts';
	import { me } from '#lib/modules/session/model/index.ts';
	import { changeIssueSecurity, IssueAccessLost, loadIssueAccess, sameSession, type IssueAccess, type SecurityLevel } from '#lib/modules/issue/model/index.ts';
	import type { Issue } from '#lib/shared/jira/api.ts';

	let { issue, onclose, onerror }: { issue: Issue; onclose: () => void; onerror: (e: unknown) => void } = $props();
	const account = me.get();
	const current = $derived(issue.props?.issuerestriction ? 'Restricted' : issue.props?.security?.items[0]?.text);
	const control = 'inline-flex min-h-control items-center gap-2 rounded-md px-2 text-left text-control hover:bg-hover pointer-coarse:min-h-11 disabled:opacity-50';
	let owner = $state<HTMLButtonElement>();
	let popup = $state<{ close: () => void }>();
	let anchor = $state.raw<DOMRect>();
	let access = $state.raw<IssueAccess>();
	let selected = $state.raw<SecurityLevel | null>();
	let saving = $state(false);
	let error = $state('');
	let cancel = $state<HTMLButtonElement>();
	const alternatives = $derived(access?.options.filter((opt) => opt.id !== access?.level?.id) ?? []);

	function finish() {
		popup?.close();
		owner?.focus({ preventScroll: true });
	}

	function keydown(event: KeyboardEvent) {
		if (!anchor || event.key !== 'Escape' || event.defaultPrevented) return;
		event.preventDefault();
		finish();
	}

	function problem(e: unknown, key: string, open: boolean) {
		if (!sameSession(account)) return;
		if (e instanceof IssueAccessLost) {
			if (page.params.key === key) onclose();
			onerror(e);
		} else if (open) {
			access = selected = undefined;
			error = (e as Error).message;
		} else if (saving) onerror(e);
	}

	async function show() {
		if (anchor) return finish();
		if (!account || !owner || saving) return;
		const at = owner.getBoundingClientRect();
		const ticket = { key: issue.key, project: issue.project.key };
		anchor = at;
		access = selected = undefined;
		error = '';
		try {
			const fresh = await loadIssueAccess(account, ticket);
			if (anchor === at && sameSession(account)) access = fresh;
		} catch (e) {
			problem(e, ticket.key, anchor === at);
		}
	}

	async function choose(level: SecurityLevel | null) {
		selected = level;
		await tick();
		cancel?.focus({ preventScroll: true });
	}

	async function save() {
		if (!account || !access || selected === undefined || saving) return;
		const key = access.key;
		saving = true;
		try {
			await changeIssueSecurity(account, access, selected);
			if (anchor) finish();
		} catch (e) {
			problem(e, key, !!anchor && !!owner?.isConnected);
		} finally {
			saving = false;
		}
	}
</script>

<svelte:document onkeydown={keydown} />

<dt class="flex min-h-row items-center truncate text-small text-text-muted max-md:min-h-0 max-md:pt-3">Security</dt>
<dd class="flex min-h-row min-w-0 items-center">
	<button bind:this={owner} class="-ml-2 min-w-0 {control}" onclick={show} aria-label="Issue security · {current ?? 'Check access'}"
		aria-haspopup="dialog" aria-expanded={!!anchor} title={current ?? 'Check issue security in Jira'} disabled={saving}>
		{#if current}<LockKeyhole class="size-icon-sm shrink-0" />{:else}<Shield class="size-icon-sm shrink-0 text-text-faint" />{/if}
		<span class="truncate" class:text-text-muted={!current}>{current ?? 'Check access'}</span>
	</button>

	{#if anchor}
		<Popover bind:this={popup} {anchor} {owner} label="Issue security" class="w-80" onclose={() => anchor = undefined}>
			{#snippet head()}
				<div class="flex items-center justify-between gap-2 border-b py-1 pl-3 pr-1">
					<h2 class="truncate font-medium">Issue security · {issue.key}</h2>
					<button class={control} aria-label="Close security" onclick={finish}><X class="size-icon" /></button>
				</div>
			{/snippet}
			<div class="flex flex-col gap-2 p-3 text-small md:max-h-[60dvh] md:overflow-y-auto">
				{#if error}
					<p class="text-danger" role="alert">{error}</p>
				{:else if access && selected !== undefined}
					<p class="font-medium wrap-anywhere">{selected ? 'Set security to “' + selected.name + '”?' : 'Clear the security level?'}</p>
					<p class="text-text-muted">{selected ? 'This changes who can see the issue. You may lose access.' : 'More people with access to this space may be able to see the issue.'}</p>
					<div class="flex justify-end gap-1">
						<button class={control} bind:this={cancel} disabled={saving} onclick={() => selected = undefined}>Cancel</button>
						<button class="{control} border font-medium text-link" disabled={saving} onclick={save}>
							{saving ? 'Checking Jira…' : selected ? 'Set level' : 'Clear level'}
						</button>
					</div>
				{:else if access}
					<p class="font-medium wrap-anywhere">{access.restricted ? 'Restricted' : access.level?.name ?? (access.level === null ? 'No security level set' : 'Security level unavailable')}</p>
					{#if access.reason}<p class="text-text-muted">{access.reason}</p>{/if}
					{#if alternatives.length || access.clear}
						<div class="flex flex-col">
							{#each alternatives as level (level.id)}
								<button class="{control} wrap-anywhere" onclick={() => choose(level)}>{level.name}</button>
							{/each}
							{#if access.clear}<button class="{control} text-text-muted" onclick={() => choose(null)}>Clear security level</button>{/if}
						</div>
					{/if}
				{:else}
					<p class="text-text-muted" role="status">Checking access…</p>
				{/if}
				{#if selected === undefined}
					<a class="{control} self-start text-link" href={account?.site + '/browse/' + encodeURIComponent(issue.key)} target="_blank" rel="noreferrer">Open issue in Jira <ExternalLink class="size-icon-sm" /></a>
				{/if}
			</div>
		</Popover>
	{/if}
</dd>
