<script lang="ts">
	import { offline } from '#lib/modules/session/model/index.ts';
	import { beforeNavigate } from '$app/navigation';
	import { onMount, untrack } from 'svelte';
	import Boxes from '@lucide/svelte/icons/boxes';
	import X from '@lucide/svelte/icons/x';
	import { accepts, objectEditor, objectKey, type ObjectField } from '#lib/modules/issue/model/index.ts';
	import ObjectPicker from '#lib/modules/views/components/assets/object-picker.svelte';
	import { showEditorDialog } from '#lib/shared/helpers/editor-dialog.ts';
	import type { Issue } from '#lib/shared/jira/api.ts';
	import type { Asset } from '#lib/shared/jira/assets.ts';

	let { issue, owner, onclose }: { issue: Issue; owner: HTMLButtonElement; onclose: () => void } = $props();
	let dialog: HTMLDialogElement;
	let fields = $state.raw<ObjectField[]>();
	let fieldId = $state('');
	let additions = $state.raw<Asset[]>([]);
	let removals = $state.raw<string[]>([]);
	let busy = $state(false);
	let interrupted = $state(false);
	let error = $state('');
	let hint = $state('');
	const field = $derived(fields?.find(item => item.id === fieldId));
	const dirty = $derived(!!(removals.length || additions.length));
	const required = $derived(field?.required && field.links.length + additions.length === removals.length);
	const editor = objectEditor(untrack(() => issue), () => !!dialog?.open && !interrupted && !document.hidden && navigator.onLine);

	onMount(() => {
		const cleanup = showEditorDialog(dialog);
		editor.load().then(items => {
			if (!dialog?.open) return;
			if (!items) error = 'Could not verify the object fields. Reopen this issue to try again.';
			fields = items;
			fieldId = items?.[0]?.id ?? '';
		});
		return cleanup;
	});

	beforeNavigate(({ cancel }) => {
		if (busy) cancel();
	});

	// Once a request has left the tab its outcome can be uncertain. Drop
	// the selection on suspension, but keep a neutral receipt for this issue.
	function suspend() {
		if (interrupted) return;
		if (!busy) { dialog?.close(); return; }
		interrupted = true;
		fields = undefined;
		additions = [];
		removals = [];
	}
	$effect(() => {
		if ($offline) untrack(suspend);
	});

	function undo(key: string) {
		removals = removals.filter(item => item !== key);
		hint = '';
	}

	function pick(item: Asset) {
		if (!field || busy) return;
		const key = objectKey(item);
		if (removals.includes(key)) return undo(key);
		if ([...field.links, ...additions].some(link => objectKey(link) === key)) {
			hint = 'This object is already linked.';
			return;
		}
		if (!accepts(field, item)) {
			hint = 'This object is not available for this field.';
			return;
		}
		hint = '';
		additions = [...additions, item];
	}

	async function save() {
		if (!field || !dirty || required || busy || error) return;
		busy = true;
		const message = await editor.save(field, additions, removals);
		if (!dialog?.open) return;
		busy = false;
		if (message) error = message;
		else dialog.close();
	}
</script>

<svelte:document onvisibilitychange={() => { if (document.hidden) suspend(); }} />
<svelte:window onoffline={suspend} onpagehide={suspend} />

<dialog bind:this={dialog} aria-label="Issue objects" onclose={() => { owner.focus({ preventScroll: true }); onclose(); }}
	oncancel={event => { if (busy) event.preventDefault(); }}
	class="editor-dialog mx-auto w-110 flex-col overflow-hidden rounded-xl border bg-surface p-0 text-text shadow-2xl backdrop:bg-black/30 open:flex">
	<h2 class="flex shrink-0 items-center gap-2 px-4 pt-3 font-medium">
		<Boxes class="size-icon text-text-muted" />Objects <span class="text-small text-text-muted">{issue.key}</span>
	</h2>
	<div class="grid min-h-0 gap-3 overflow-y-auto overscroll-contain px-4 py-3" aria-busy={busy} inert={busy}>
		{#if interrupted && busy}
			<p role="status" class="text-small text-text-muted">Waiting for Jira…</p>
		{:else if error}
			<p role="alert" class="text-small text-danger">{error}</p>
		{:else if !fields}
			<p role="status" class="text-small text-text-muted">Checking fields…</p>
		{:else if field}
			{#if fields.length > 1}
				<label class="grid min-w-0 gap-1 text-small text-text-muted">
					Object field
					<select class="min-h-control min-w-0 rounded-md border bg-card px-2 text-control text-text pointer-coarse:min-h-11"
						bind:value={fieldId} disabled={dirty} onchange={() => hint = ''}>
						{#each fields as item (item.id)}<option value={item.id}>{item.name}</option>{/each}
					</select>
				</label>
			{:else}
				<p class="text-small text-text-muted wrap-anywhere">{field.name}</p>
			{/if}
			{#if field.links.length || additions.length}
				<div class="flex min-w-0 flex-wrap gap-1.5">
					{#each field.links as link (objectKey(link))}
						{@const key = objectKey(link)}
						{@const removed = removals.includes(key)}
						<button class="flex min-h-control items-center gap-1.5 rounded-md border px-2 text-small hover:bg-hover pointer-coarse:min-h-11"
							aria-label={(removed ? 'Undo unlink of' : 'Unlink') + ' object #' + link.id}
							onclick={() => { if (removed) undo(key); else removals = [...removals, key]; }}>
							<span class:line-through={removed}>Object #{link.id}</span>
							{#if removed}<span class="text-link">Undo</span>{:else}<X class="size-icon-sm" />{/if}
						</button>
					{/each}
					{#each additions as item (objectKey(item))}
						<button class="flex min-h-control max-w-full items-center gap-1.5 rounded-md border bg-selected px-2 text-small hover:bg-hover pointer-coarse:min-h-11"
							aria-label={'Remove ' + item.key + ' from selection'} onclick={() => additions = additions.filter(link => link !== item)}>
							<span class="truncate">{item.key} · {item.label}</span><X class="size-icon-sm shrink-0" />
						</button>
					{/each}
				</div>
			{/if}
			{#if required || hint}
				<p class="text-small text-text-muted" role="status">{required ? 'This field requires an object.' : hint}</p>
			{/if}
			{#key fieldId}<ObjectPicker onpick={pick} disabled={busy} />{/key}
		{:else}
			<p role="status" class="text-small text-text-muted">No object fields are available to edit on this issue.</p>
		{/if}
	</div>
	<footer class="flex shrink-0 items-center justify-end gap-2 border-t px-4 py-2">
		<button class="min-h-control rounded-md border px-3 hover:bg-hover pointer-coarse:min-h-11"
			disabled={busy} onclick={() => dialog.close()}>{field && !error ? 'Cancel' : 'Close'}</button>
		{#if field && !error}
			<button class="min-h-control rounded-md bg-accent px-3 text-on-accent disabled:opacity-50 pointer-coarse:min-h-11"
				disabled={!dirty || required || busy} onclick={save}>{busy ? 'Saving…' : 'Save changes'}</button>
		{/if}
	</footer>
</dialog>
