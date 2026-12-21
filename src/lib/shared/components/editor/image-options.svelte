<script lang="ts">
	import { tick, untrack } from 'svelte';
	import Link from '@lucide/svelte/icons/link';
	import { Editor } from '@tiptap/core';
	import type { Node } from '@tiptap/pm/model';
	import { captionDoc, safe, withCaption, type Adf, type View } from '#lib/shared/jira/adf.ts';
	import { clipboardHTML } from './clipboard.ts';
	import { apply } from './commands.ts';
	import { inline } from './inline-tools.ts';
	import { captionExtensions } from './schema.ts';

	const { editor, close }: { editor: Editor; close: () => void } = $props();

	// Pick by position, since a single screenshot may be used twice with different captions.
	const images: { node: Node; pos: number; view: View; adf: Adf }[] = [];
	untrack(() => editor.state.doc.descendants((node, pos) => {
		const { adf, view } = node.attrs;
		if (adf?.type === 'mediaSingle' && view?.files?.[0]?.mime.startsWith('image/')) images.push({ node, pos, adf, view });
	}));
	let index = $state(0);
	const image = $derived(images[index]);
	let width = $state('');
	let error = $state(false);
	let host = $state<HTMLDivElement>();
	let caption = $state.raw<Editor>();
	let original: Node;
	let active = $state<string[]>([]);
	let url = $state<string>();
	let input = $state<HTMLInputElement>();
	const valid = $derived(url === undefined || (safe(url.trim()) && URL.canParse(url.trim())));
	const button = 'grid size-control shrink-0 place-items-center rounded-md hover:bg-hover aria-pressed:bg-accent-tint aria-pressed:text-accent pointer-coarse:size-11';

	// Draft edits stay here until Apply. Changing the selected occurrence also resets undo.
	$effect(() => {
		if (!image || !host) return;
		const e = new Editor({
			element: host,
			extensions: captionExtensions(),
			content: captionDoc(image.adf),
			editorProps: {
				attributes: { role: 'textbox', 'aria-label': 'Caption' },
				transformPastedHTML: clipboardHTML,
				handleKeyDown: (_, event) => {
					if (event.isComposing) return false;
					if (event.key === 'Enter') save();
					else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') editLink();
					else return false;
					event.stopPropagation();
					return true;
				}
			},
			onTransaction: ({ editor }) => active = [...inline.map((t) => t.type), 'link'].filter((type) => editor.isActive(type))
		});
		caption = e;
		original = e.state.doc;
		url = undefined;
		return () => e.destroy();
	});

	async function editLink() {
		url = caption?.getAttributes('link').href ?? '';
		await tick();
		input?.focus();
	}

	function setLink() {
		if (!caption || !valid || url === undefined) return;
		apply(caption, 'Link URL', url.trim());
		url = undefined;
		caption.commands.focus();
	}

	function save() {
		if (!caption || !valid) return;
		if (url !== undefined) setLink();
		const { node, pos, adf, view } = image;
		const { doc, tr } = editor.state;
		if (pos >= doc.content.size || doc.nodeAt(pos) !== node) return (error = true);
		const changed = !caption.state.doc.eq(original);
		const next = changed ? withCaption(adf, caption.getJSON()) : { ...adf };
		const display = { ...view };
		if (changed) display.caption = next.content?.some((n) => n.type === 'caption') ? caption.getText() : undefined;
		if (width) {
			display.width = Number(width);
			next.attrs = { ...adf.attrs, width: display.width, widthType: 'percentage' };
		}
		editor.view.dispatch(tr.setNodeMarkup(pos, undefined, { ...node.attrs, adf: next, view: display }));
		close();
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
	<div class="min-w-0 overflow-hidden rounded-md border focus-within:border-accent">
		<div bind:this={host} class="min-h-control max-h-24 overflow-y-auto px-2 py-1.5"></div>
		<div class="flex items-center overflow-x-auto border-t text-text-muted" role="group" aria-label="Text formatting">
			{#each inline as tool (tool.type)}
				<button type="button" class={button} aria-label={tool.label} title={tool.label} aria-pressed={active.includes(tool.type)}
					onmousedown={(e) => e.preventDefault()} onclick={() => { if (caption) { tool.run(caption); caption.commands.focus(); } }}>
					<tool.icon class="size-icon-sm" />
				</button>
			{/each}
			<button type="button" class={button} aria-label="Link" title="Link" aria-pressed={active.includes('link')}
				onmousedown={(e) => e.preventDefault()} onclick={editLink}><Link class="size-icon-sm" /></button>
		</div>
	</div>
	{#if url !== undefined}
		<input bind:this={input} type="url" aria-label="Link URL" placeholder="Link URL" bind:value={url}
			class="h-control min-w-0 rounded-md border px-2 outline-none focus:border-accent"
			onkeydown={(e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); e.stopPropagation(); setLink(); } }} />
		<div class="flex justify-end gap-1">
			{#if active.includes('link')}
				<button type="button" class="mr-auto h-control rounded-md px-2 hover:bg-hover" onclick={() => { caption?.chain().focus().extendMarkRange('link').unsetLink().run(); url = undefined; }}>Remove link</button>
			{/if}
			<button type="button" class="h-control rounded-md px-2 hover:bg-hover disabled:opacity-50" disabled={!valid} onclick={setLink}>Set link</button>
		</div>
	{/if}
	{#if error}<p role="alert" class="text-small text-danger">The image changed. Reopen image options.</p>{/if}
{/if}
<div class="flex items-center justify-end gap-2">
	<button type="button" class="h-control rounded-md px-2 hover:bg-hover" onclick={close}>Cancel</button>
	<button type="button" class="h-control rounded-md bg-accent px-3 text-on-accent disabled:opacity-50" disabled={!image || error || !valid} onclick={save}>Apply</button>
</div>
