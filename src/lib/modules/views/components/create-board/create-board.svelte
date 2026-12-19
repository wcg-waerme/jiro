<script lang="ts">
	import { onMount } from 'svelte';
	import { api, JiraError, type View } from '#lib/shared/jira/api.ts';
	import { holdUpdate } from '#lib/shared/helpers/update-lock.ts';
	import { fail, me, offline } from '#lib/modules/session/model/index.ts';
	import { sameSession } from '#lib/modules/issue/model/index.ts';
	import { catalog, filters, loadCatalog, projects, ranked } from '#lib/modules/views/model/index.ts';

	let { onclose, oncreated }: { onclose: () => void; oncreated: (board: View) => void } = $props();
	const owner = me.get();
	let dialog: HTMLDialogElement;
	let name = $state('');
	let type = $state<'kanban' | 'scrum'>('kanban');
	let project = $state('');
	let source = $state('');
	let busy = $state(false);
	let uncertain = $state(false);
	let error = $state('');
	const views = $derived($filters.filter((v) => /^f-[1-9]\d*$/.test(v.id) && Number.isSafeInteger(Number(v.id.slice(2))))
		.sort((a, b) => a.name.localeCompare(b.name)));
	const view = $derived(views.find((v) => v.id === source));
	const spaces = $derived.by(() => {
		const byKey = new Map(($catalog?.projects ?? []).map((p) => [p.key, p.name]));
		for (const p of $projects) byKey.set(p.id.slice(2), p.name);
		return [...byKey].sort((a, b) => a[1].localeCompare(b[1]));
	});
	const blocked = $derived(busy || uncertain || $offline || !name.trim() || name.trim().length >= 255 || !view || !spaces.some(([key]) => key === project));

	onMount(() => {
		dialog.showModal();
		void loadCatalog();
		const release = holdUpdate();
		// Keep the form and submit button within Safari's visual viewport while the keyboard is open.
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

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		if (blocked || !view) return;
		if (!sameSession(owner) || owner.kind !== 'cloud') {
			error = 'Reopen this form in your Jira Cloud account.';
			return;
		}
		busy = true;
		error = '';
		let board: View;
		try {
			// A board references the saved Jira view as-is, including its sharing and sort order.
			const result = await api<{ id: number; name?: string }>('POST', 'agile/1.0/board', {
				name: name.trim(), type, filterId: Number(view.id.slice(2)), location: { type: 'project', projectKeyOrId: project }
			});
			if (!Number.isSafeInteger(result?.id) || result.id < 1 || !sameSession(owner)) throw new Error();
			board = { id: 'b-' + result.id, name: result.name || name.trim(), jql: '', board: { id: result.id, type } };
		} catch (e) {
			if (e instanceof JiraError && e.status === 401 && sameSession(owner)) fail(e);
			// A lost response can mean a board was created. Never queue or repeat that POST.
			uncertain = !(e instanceof JiraError) || e.status >= 500 || e.status === 408;
			error = uncertain ? 'Creation could not be confirmed. Check Jira for this board before trying again.' : (e as Error).message;
			return;
		} finally {
			busy = false;
		}
		oncreated(board);
	}

	const control = 'w-full min-w-0 min-h-control rounded-md border bg-card px-2 text-control text-text pointer-coarse:min-h-11';
</script>

<dialog bind:this={dialog} aria-label="New board" {onclose} oncancel={(e) => { if (busy) e.preventDefault(); }}
	class="mx-auto w-110 overflow-hidden rounded-xl border bg-surface p-0 text-text shadow-2xl backdrop:bg-black/30 open:flex">
	<form class="flex min-h-0 min-w-0 flex-1 flex-col" aria-busy={busy} onsubmit={submit}>
		<h2 class="shrink-0 px-4 pt-3 font-medium">New board</h2>
		<div class="flex min-h-0 flex-col gap-3 overflow-y-auto px-4 py-3" inert={busy || uncertain}>
			<label class="grid gap-1 text-small text-text-muted">
				Board name
				<input class={control} bind:value={name} maxlength="254" required />
			</label>
			<label class="grid gap-1 text-small text-text-muted">
				Board type
				<select class={control} bind:value={type}>
					<option value="kanban">Kanban</option>
					<option value="scrum">Scrum</option>
				</select>
			</label>
			<label class="grid gap-1 text-small text-text-muted">
				Space
				<select class={control} bind:value={project} required>
					<option value="" disabled>{spaces.length ? 'Choose a space…' : 'No spaces available'}</option>
					{#each spaces as [key, title] (key)}<option value={key}>{title} ({key})</option>{/each}
				</select>
			</label>
			<label class="grid gap-1 text-small text-text-muted">
				Saved view
				<select class={control} bind:value={source} required>
					<option value="" disabled>{views.length ? 'Choose a view…' : 'No saved views'}</option>
					{#each views as v (v.id)}<option value={v.id}>{v.name}</option>{/each}
				</select>
			</label>
			{#if !views.length}
				<p class="text-small text-text-muted">Save a view in Search or open a shared view in Quick find first.</p>
			{:else}
				<p class="text-small text-text-muted">Board access follows the saved view’s sharing and Jira permissions. A private view can make this board private.</p>
				{#if !view || !ranked(view.jql)}
					<p class="text-small text-text-muted">To drag issues into a new order, choose a view sorted by Rank first.</p>
				{/if}
			{/if}
		</div>
		<footer class="shrink-0 border-t px-4 py-2">
			{#if error || $offline}<p role="alert" class="mb-2 max-h-16 overflow-y-auto text-small break-words text-danger">{error || 'Connect to Jira to create a board.'}</p>{/if}
			<div class="flex items-center justify-end gap-2">
				<button type="button" class="min-h-control rounded-md border px-3 hover:bg-hover pointer-coarse:min-h-11" disabled={busy} onclick={() => dialog.close()}>{uncertain ? 'Close' : 'Cancel'}</button>
				<button class="min-h-control rounded-md bg-accent px-3 text-on-accent disabled:opacity-50 pointer-coarse:min-h-11" disabled={blocked}>{busy ? 'Creating…' : 'Create in Jira'}</button>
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
