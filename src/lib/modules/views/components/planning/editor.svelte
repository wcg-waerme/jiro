<script lang="ts">
	import { beforeNavigate } from '$app/navigation';
	import { getAbortSignal, onMount, untrack } from 'svelte';
	import Box from '@lucide/svelte/icons/box';
	import Target from '@lucide/svelte/icons/target';
	import { me, offline, revalidate } from '#lib/modules/session/model/index.ts';
	import { currentCloud, planningRead, planningSaving, savePlanning } from '#lib/modules/views/model/index.ts';
	import { holdUpdate } from '#lib/shared/helpers/update-lock.ts';
	import type { PlanningAction } from '#lib/shared/jira/planning-actions.ts';
	import type { PlanningEntry, PlanningItem, PlanningKind } from '#lib/shared/jira/planning-directory.ts';
	import LinkDirectory from './link-directory.svelte';

	let { action, kind, item, related, allowed, owner, onclose, onsaved }: {
		action: PlanningAction['action'];
		kind: PlanningKind;
		item?: PlanningItem;
		related: PlanningEntry[];
		allowed: boolean;
		owner: HTMLButtonElement;
		onclose: () => void;
		onsaved: (item: PlanningItem) => void;
	} = $props();

	const account = me.get();
	const other = $derived(kind === 'goal' ? 'project' : 'goal');
	const title = $derived(action === 'link' ? 'Link ' + other : (action === 'create' ? 'New ' : 'Edit ') + kind);
	const submitLabel = $derived(action === 'edit' ? 'Save changes' : action === 'create' ? 'Create ' + kind : title);
	const control = 'min-h-control w-full min-w-0 rounded-md border bg-card px-2 text-control text-text pointer-coarse:min-h-11';
	let dialog: HTMLDialogElement;
	let name = $state(untrack(() => item?.label ?? ''));
	let date = $state(untrack(() => item?.targetDate ?? ''));
	type GoalType = { id: string; name: string };
	let types = $state.raw<GoalType[]>();
	let goalType = $state('');
	let choice = $state.raw<PlanningItem>();
	const authorized = $derived(allowed && !$offline);
	const needsType = $derived(action === 'create' && kind === 'goal');
	const showDate = $derived(action !== 'edit' || kind === 'goal');

	$effect(() => {
		if (!authorized) {
			choice = undefined;
			types = undefined;
			goalType = '';
			return;
		}
		if (!needsType || !account?.sessionId || !currentCloud(account)) return;
		const signal = getAbortSignal();
		planningRead<{ types: GoalType[] }>(account.sessionId, { section: 'goalTypes' }, signal).then(result => {
			if (signal.aborted || !currentCloud(account)) return;
			types = result.types;
			if (types.length === 1) goalType = types[0].id;
		}).catch(reason => {
			if (signal.aborted || !currentCloud(account)) return;
			types = [];
			if (reason === 401) void revalidate(true);
		});
	});

	let error = $state('');
	let uncertain = $state(false);
	const linked = $derived(new Set(related.filter(entry => entry.direct).map(entry => entry.id)));
	const ready = $derived(authorized && !uncertain);
	const input = $derived.by((): PlanningAction | undefined => {
		if (action === 'link') {
			if (!item || !choice || choice.kind !== other || linked.has(choice.id)) return;
			return kind === 'goal'
				? { action, goal: item.id, project: choice.id }
				: { action, goal: choice.id, project: item.id };
		}
		const value = name.trim();
		if (!value || value.length > 255) return;
		if (action === 'create') {
			if (kind === 'project') return { action, kind, name: value, targetDate: date || undefined };
			if (!types?.some(type => type.id === goalType)) return;
			return { action, kind, name: value, targetDate: date || undefined, goalType };
		}
		if (!item || (!date && item.targetDate)) return;
		const targetDate = date !== (item.targetDate ?? '') ? date : undefined;
		if (!targetDate && value === item.label) return;
		return {
			action, kind, id: item.id, name: value, previousName: item.label,
			targetDate, previousDate: item.targetDate
		};
	});

	onMount(() => {
		dialog.showModal();
		const release = holdUpdate();
		// Safari may pan as well as shrink the viewport when the keyboard opens.
		const viewport = window.visualViewport;
		const fit = () => {
			if (!viewport) return;
			dialog.style.setProperty('--top', viewport.offsetTop + 'px');
			dialog.style.setProperty('--height', viewport.height + 'px');
		};
		fit();
		viewport?.addEventListener('resize', fit);
		viewport?.addEventListener('scroll', fit);
		return () => {
			viewport?.removeEventListener('resize', fit);
			viewport?.removeEventListener('scroll', fit);
			release();
		};
	});

	beforeNavigate(({ cancel }) => {
		if (currentCloud(account) && planningSaving.get()) cancel();
	});

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		if (!ready || !input || $planningSaving) return;
		error = '';
		const request = input;
		const result = await savePlanning(account, request, () => dialog?.open && ready && !!input);
		if (!dialog?.open || !currentCloud(account)) return;
		if ('error' in result) {
			error = result.error;
			uncertain = !!result.uncertain;
			return;
		}
		dialog.close();
		onsaved(result.item);
	}
</script>

<dialog bind:this={dialog} aria-label={title} onclose={() => { owner.focus({ preventScroll: true }); onclose(); }}
	oncancel={event => { if ($planningSaving) event.preventDefault(); }}
	class="mx-auto w-110 overflow-hidden rounded-xl border bg-surface p-0 text-text shadow-2xl backdrop:bg-black/30 open:flex">
	<form class="flex min-h-0 min-w-0 flex-1 flex-col" aria-busy={$planningSaving} onsubmit={submit}>
		<h2 class="flex shrink-0 items-center gap-2 px-4 pt-3 font-medium">
			{#if (action === 'link' ? other : kind) === 'goal'}
				<Target class="size-icon text-accent" />
			{:else}
				<Box class="size-icon text-accent" />
			{/if}
			{title}
		</h2>
		<div class="flex min-h-0 flex-col gap-3 overflow-y-auto overscroll-contain px-4 py-3" inert={$planningSaving}>
			{#if authorized}
				{#if action === 'link' && item}
					<p class="text-small text-text-muted wrap-anywhere">Link an existing {other} to <strong class="font-medium text-text">{item.label}</strong> in Atlassian.</p>
					<LinkDirectory kind={other} source={item.id} {linked} bind:choice disabled={!ready} />
				{:else}
					<label class="grid gap-1 text-small text-text-muted">
						Name
						<input class={control} placeholder={kind === 'goal' ? 'Goal name' : 'Project name'} bind:value={name} maxlength="255" required readonly={uncertain} />
					</label>
					{#if needsType}
						{#if !types}
							<p role="status" class="text-small text-text-muted">Loading goal types…</p>
						{:else if !types.length}
							<p role="alert" class="text-small text-danger">No goal types available. Check access to goal types in Atlassian and reopen this form.</p>
						{:else if types.length > 1}
							<label class="grid gap-1 text-small text-text-muted">
								Goal type
								<select class={control} bind:value={goalType} required disabled={uncertain}>
									<option value="" disabled>Choose a type…</option>
									{#each types as type (type.id)}<option value={type.id}>{type.name}</option>{/each}
								</select>
							</label>
						{/if}
					{/if}
					{#if showDate}
						<label class="grid gap-1 text-small text-text-muted">
							Target date
							<input class={control} type="date" bind:value={date} required={!!item?.targetDate} readonly={uncertain} />
						</label>
					{/if}
					{#if item?.targetDate && !date}
						<p class="text-small text-danger" role="alert">Choose a date. An existing target date can’t be removed here.</p>
					{/if}
				{/if}
			{/if}
		</div>
		<footer class="shrink-0 border-t px-4 py-2">
			{#if error || (!ready && !$planningSaving)}
				<p role="alert" class="mb-2 max-h-16 overflow-y-auto text-small wrap-anywhere text-danger">{error || 'Waiting for access to Atlassian.'}</p>
			{/if}
			<div class="flex items-center justify-end gap-2">
				<button type="button" class="min-h-control rounded-md border px-3 hover:bg-hover pointer-coarse:min-h-11"
					disabled={$planningSaving} onclick={() => dialog.close()}>{uncertain ? 'Close' : 'Cancel'}</button>
				<button type="submit" class="min-h-control rounded-md bg-accent px-3 text-on-accent disabled:opacity-50 pointer-coarse:min-h-11"
					disabled={!ready || !input || $planningSaving}>{$planningSaving ? 'Saving…' : submitLabel}</button>
			</div>
		</footer>
	</form>
</dialog>

<style>
	dialog {
		inset: calc(var(--top, 0px) + var(--action-inset-top)) var(--action-inset-right) auto var(--safe-area-left);
		margin-top: min(8dvh, 3rem);
		max-width: calc(100vw - var(--safe-area-left) - var(--action-inset-right) - 1rem);
		max-height: calc(var(--height, 100dvh) - var(--action-inset-top) - var(--safe-area-bottom) - min(8dvh, 3rem) - 0.5rem);
	}
</style>
