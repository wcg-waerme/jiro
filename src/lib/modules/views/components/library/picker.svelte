<script lang="ts">
	import { onMount } from 'svelte';
	import { showEditorDialog } from '#lib/shared/helpers/editor-dialog.ts';
	import X from '@lucide/svelte/icons/x';
	import DirectoryList from './directory-list.svelte';
	import type { Directory, Entry } from '../../model/library-navigation.ts';

	let { kind, title, note, onpick, onclose }: {
		kind: Directory; title: string; note: string; onpick: (entry: Entry) => void; onclose: () => void;
	} = $props();
	let dialog: HTMLDialogElement;
	onMount(() => {
		const close = showEditorDialog(dialog);
		dialog.querySelector('input')?.focus();
		return close;
	});
</script>

<dialog bind:this={dialog} aria-label={title} class="editor-dialog mx-auto w-[30rem] flex-col overflow-hidden rounded-xl border bg-surface open:flex p-3 text-text shadow-xl backdrop:bg-black/50"
	oncancel={e => { e.preventDefault(); onclose(); }}>
	<header class="flex shrink-0 items-center gap-2 pb-1">
		<h2 class="min-w-0 flex-1 truncate font-semibold">{title}</h2>
		<button class="grid size-8 place-items-center rounded-md hover:bg-hover pointer-coarse:size-11" aria-label="Close" onclick={onclose}><X class="size-icon" /></button>
	</header>
	<p class="shrink-0 pb-3 text-small text-text-muted">{note}</p>
	<div class="min-h-0 overflow-y-auto overscroll-contain">
		<DirectoryList {kind} {onpick} compact />
	</div>
</dialog>
