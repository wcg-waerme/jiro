<script lang="ts">
	import { untrack } from 'svelte';
	import type { Editor } from '@tiptap/core';
	import type { Node } from '@tiptap/pm/model';
	import type { Adf, View } from '#lib/shared/jira/adf.ts';

	const { editor, close }: { editor: Editor; close: () => void } = $props();

	// Pick by position, since a single screenshot may be used twice with different captions.
	const images: { node: Node; pos: number; view: View; adf: Adf }[] = [];
	untrack(() => editor.state.doc.descendants((node, pos) => {
		const { adf, view } = node.attrs;
		if (adf?.type === 'mediaSingle' && view?.files?.[0]?.mime.startsWith('image/')) images.push({ node, pos, adf, view });
	}));
	let index = $state(0);
	const image = $derived(images[index]);
	const original = $derived(image?.adf.content?.find((n) => n.type === 'caption'));
	const rich = $derived(original?.content?.some((n) => n.type !== 'text' || n.marks?.length));
	let caption = $derived(image?.view.caption ?? '');
	let width = $state('');
	let error = $state(false);

	function save() {
		const { node, pos, adf, view } = image;
		const { doc, tr } = editor.state;
		if (!doc.nodeAt(pos)?.eq(node)) return (error = true);
		const next = { ...adf };
		const display = { ...view };
		if (width) {
			display.width = Number(width);
			next.attrs = { ...adf.attrs, width: display.width, widthType: 'percentage' };
		}
		if (!rich && caption !== (view.caption ?? '')) {
			display.caption = caption.trim();
			next.content = (adf.content ?? []).filter((n) => n.type !== 'caption');
			if (display.caption) next.content.push({ ...original, type: 'caption', content: [{ type: 'text', text: display.caption }] });
		}
		editor.view.dispatch(tr.setNodeMarkup(pos, undefined, { ...node.attrs, adf: next, view: display }));
		close();
	}

	function keys(e: KeyboardEvent) {
		if (e.isComposing || (e.key !== 'Escape' && e.key !== 'Enter')) return;
		e.preventDefault();
		e.stopPropagation();
		if (e.key === 'Escape') close();
		else save();
	}
</script>

{#if image}
	<select class="h-control rounded-md border bg-card px-2" aria-label="Image" bind:value={index} onchange={() => { width = ''; error = false; }}>
		{#each images as img, i (img.pos)}<option value={i}>{i + 1} · {img.view.files![0].name}</option>{/each}
	</select>
	<select class="h-control rounded-md border bg-card px-2" aria-label="Image width" bind:value={width}>
		<option value="">Keep current width</option>
		{#each [25, 50, 75, 100] as w (w)}<option value={String(w)}>{w}%</option>{/each}
	</select>
	<input type="text" class="h-control rounded-md border px-2 outline-none focus:border-accent" aria-label="Caption" placeholder="Caption" disabled={rich} bind:value={caption} onkeydown={keys} />
	{#if rich}<p class="text-small text-text-muted">Edit this formatted caption in Jira.</p>{/if}
	{#if error}<p role="alert" class="text-small text-danger">The image changed. Reopen image options.</p>{/if}
{/if}
<div class="flex items-center justify-end gap-2">
	<button type="button" class="h-control rounded-md px-2 hover:bg-hover" onclick={close}>Cancel</button>
	<button type="button" class="h-control rounded-md bg-accent px-3 text-on-accent disabled:opacity-50" disabled={!image || error} onclick={save}>Apply</button>
</div>
