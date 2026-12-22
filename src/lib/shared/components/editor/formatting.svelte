<script lang="ts">
	import type { Editor } from '@tiptap/core';
	import { onMount, tick } from 'svelte';
	import ListChecks from '@lucide/svelte/icons/list-checks';
	import List from '@lucide/svelte/icons/list';
	import ListOrdered from '@lucide/svelte/icons/list-ordered';
	import { inline } from './inline-tools.ts';
	import Heading from '@lucide/svelte/icons/heading';
	import Quote from '@lucide/svelte/icons/quote';
	import SquareCode from '@lucide/svelte/icons/square-code';
	import Link from '@lucide/svelte/icons/link';
	import Paperclip from '@lucide/svelte/icons/paperclip';
	import Ellipsis from '@lucide/svelte/icons/ellipsis';
	import IndentIncrease from '@lucide/svelte/icons/indent-increase';
	import IndentDecrease from '@lucide/svelte/icons/indent-decrease';
	import { safe } from '#lib/shared/jira/adf.ts';
	import { Popup } from '#lib/shared/components/popup/index.ts';
	import { Popover } from '#lib/shared/components/popover/index.ts';
	import { rem, type Box } from '#lib/shared/helpers/ui.ts';
	import ImageOptions from './image-options.svelte';
	import { displays, putSmartLink, smartLinks, editableCard, urlAtCaret } from './smart-link.ts';
	import { webUrl } from '#lib/shared/helpers/links.ts';
	import type { Display } from '#lib/shared/jira/smart-link.ts';
	import { actions, apply, initial, listItem, type Action, type Field } from './commands.ts';

	const { editor, attach, choosing }: { editor: Editor; attach?: () => void; choosing: boolean } = $props();
	const touch = matchMedia('(pointer: coarse)').matches;

	const blocks = [
		{ icon: List, label: 'Bullet list', type: 'bulletList', run: (e: Editor) => e.commands.toggleBulletList() },
		{ icon: ListOrdered, label: 'Numbered list', type: 'orderedList', run: (e: Editor) => e.commands.toggleOrderedList() },
		{ icon: Heading, label: 'Heading', type: 'heading', run: (e: Editor) => e.commands.toggleHeading({ level: 2 }) },
		{ icon: Quote, label: 'Quote', type: 'blockquote', run: (e: Editor) => e.commands.toggleBlockquote() },
		{ icon: SquareCode, label: 'Code block', type: 'codeBlock', run: (e: Editor) => e.commands.toggleCodeBlock() }
	];
	const names = [...inline, ...blocks].map((t) => t.type).concat('taskList', 'listItem', 'taskItem', 'table', 'link');
	let active = $state<string[]>([]);
	let toolbar: HTMLDivElement;
	let pressing = $state(false);
	let selection = $state<Box>();
	let panel = $state.raw<{ anchor: Box; field?: Field }>();
	let slash = $state.raw<{ anchor: Box; from: number; to: number }>();
	let items = $state.raw<Action[]>([]);
	let input = $state<HTMLInputElement>();
	let query = $state('');
	let index = $state(0);
	let list = $state<HTMLElement>();
	let links = $state.raw<ReturnType<typeof smartLinks>>([]);
	let hyperlink = $state.raw<ReturnType<typeof urlAtCaret>>();
	let stale = $state(false);
	let display = $state<Display>('Inline');
	const matches = $derived(items.filter((item) => (item.label + ' ' + (item.keywords ?? '')).toLowerCase().includes(query.trim().toLowerCase())));
	const field = $derived(panel?.field);
	const smart = $derived(field === 'Smart link URL' || field === 'Edit smart link');
	const selected = $derived(field === 'Edit smart link' ? links[index] : undefined);
	const modes = $derived(smart && !stale ? displays(editor, selected) : []);
	const valid = $derived.by(() => {
		const value = query.trim();
		if (field === 'Link URL') return safe(value);
		if (smart) return !stale && webUrl(value) && modes.includes(display) &&
			(!selected || value !== selected.url || display !== selected.kind) &&
			(!hyperlink || value !== hyperlink.url || display !== 'URL');
		return !!value || field === 'Code language';
	});

	export const transient = () => !!slash && matches.length > 0;
	export const editing = () => !!panel || toolbar?.contains(document.activeElement);

	function refresh() {
		active = names.filter((type) => editor.isActive(type));
		const { from, to } = editor.state.selection;
		selection = undefined;
		if (!touch && editor.isFocused && from !== to && editor.state.doc.textBetween(from, to)) {
			// A mouse gets a compact bar by the selection. Touch keeps the system selection handles free.
			const { left, top, bottom } = editor.view.coordsAtPos(from);
			const margin = 7 * rem();
			const x = Math.min(innerWidth - margin, Math.max(left, margin));
			selection = { left: x, right: x, top, bottom };
		}
	}

	// Only a typed slash after whitespace or at the start of a line. Paths, URLs and code stay literal.
	function changed() {
		refresh();
		const { empty, $from: caret, from } = editor.state.selection;
		const match = empty && editor.isFocused && !editor.isActive('codeBlock') && !editor.isActive('code')
			&& /(?:^|\s)\/([\w-]*)$/.exec(caret.parent.textBetween(0, caret.parentOffset, '', '\uFFFC'));
		if (!match) {
			slash = undefined;
			return;
		}
		const start = from - match[1].length - 1;
		if (slash?.from !== start) items = actions(editor);
		query = match[1];
		index = 0;
		slash = { anchor: editor.view.coordsAtPos(start), from: start, to: from };
	}

	onMount(() => {
		refresh();
		// Moving focus on pointerdown must not move the next control (e.g. Comment) out from under the pointer.
		let frame = 0;
		const press = () => {
			cancelAnimationFrame(frame);
			pressing = editing() || editor.view.dom.contains(document.activeElement);
		};
		const release = () => {
			if (pressing) frame = requestAnimationFrame(() => { pressing = false; });
		};
		const move = () => {
			refresh();
			if (slash && editor.state.selection.from !== slash.to) slash = undefined;
		};
		// Dismounting a focused editor during navigation can synchronously fire blur while
		// Svelte is rendering the next issue. Don’t write into that render or a new selection.
		const blur = () => queueMicrotask(() => {
			if (editor.isDestroyed || editor.isFocused) return;
			selection = undefined;
			slash = undefined;
		});
		const scroll = (e: Event) => {
			selection = undefined;
			if (slash && e.target instanceof Element && e.target.contains(editor.view.dom)) slash = { ...slash, anchor: editor.view.coordsAtPos(slash.from) };
		};
		editor.on('update', changed).on('selectionUpdate', move).on('focus', refresh).on('blur', blur);
		addEventListener('scroll', scroll, true);
		addEventListener('pointerdown', press, true);
		addEventListener('pointerup', release, true);
		addEventListener('pointercancel', release, true);
		addEventListener('blur', release);
		return () => {
			editor.off('update', changed).off('selectionUpdate', move).off('focus', refresh).off('blur', blur);
			removeEventListener('scroll', scroll, true);
			removeEventListener('pointerdown', press, true);
			removeEventListener('pointerup', release, true);
			removeEventListener('pointercancel', release, true);
			removeEventListener('blur', release);
			cancelAnimationFrame(frame);
		};
	});

	function close() {
		panel = undefined;
		if (!editor.isDestroyed) editor.commands.focus();
	}

	function followCaret() {
		if (!panel || editor.isDestroyed) return;
		const anchor = editor.view.coordsAtPos(editor.state.selection.from);
		if (anchor.bottom < 0 || anchor.top > innerHeight) panel = undefined;
		else panel = { ...panel, anchor };
	}

	function open(anchor: Box, field?: Field) {
		selection = undefined;
		slash = undefined;
		const { $from: caret, empty } = editor.state.selection;
		if (field === 'Link URL' && editableCard((empty ? caret.nodeBefore : caret.nodeAfter)?.attrs.adf)) field = 'Edit smart link';
		hyperlink = field === 'Link URL' || field === 'Smart link URL' ? urlAtCaret(editor) : undefined;
		if (hyperlink) field = 'Smart link URL';
		panel = { anchor, field };
		display = hyperlink ? 'URL' : 'Inline';
		stale = false;
		query = hyperlink?.url ?? (field ? initial(editor, field) : '');
		index = 0;
		items = field ? [] : actions(editor);
		if (field === 'Edit smart link') {
			// A slash command has been deleted by now. Collect positions from the resulting document.
			links = smartLinks(editor);
			const { from, empty } = editor.state.selection;
			index = Math.max(0, links.findIndex(({ pos, node }) => pos === from || (empty && pos + node.nodeSize === from)));
			query = links[index]?.url ?? '';
			display = links[index]?.kind ?? 'Inline';
			stale = !links.length;
		}
		tick().then(() => {
			if (!touch || field) input?.focus({ preventScroll: true });
		});
	}

	function run(action?: Action) {
		if (!action) return;
		const current = panel ?? slash;
		if (slash) {
			const range = slash;
			slash = undefined;
			editor.commands.deleteRange(range);
		}
		if (action.field && current) return open(current.anchor, action.field);
		action.run?.(editor);
		close();
	}

	function confirm() {
		if (!field || !valid) return;
		if (smart) {
			if (!putSmartLink(editor, query.trim(), display, selected, hyperlink)) {
				stale = true;
				return;
			}
		} else apply(editor, field, query.trim());
		close();
	}

	function navigate(e: KeyboardEvent) {
		if (e.isComposing) return false;
		if (e.key === 'Escape') {
			slash = undefined;
			if (panel) close();
		} else if (e.key === 'Enter' && field) confirm();
		else if (e.key === 'Enter' && !matches.length) e.preventDefault(); // keep an empty menu from submitting the comment
		else if (!field && matches.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
			index = (index + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length;
			tick().then(() => list?.children[index]?.scrollIntoView({ block: 'nearest' }));
		} else if (!field && matches.length && (e.key === 'Enter' || e.key === 'Tab')) run(matches[index]);
		else return false;
		e.preventDefault();
		e.stopPropagation();
		return true;
	}

	export function keydown(e: KeyboardEvent) {
		if (e.isComposing) return false;
		if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
			e.stopPropagation();
			open(editor.view.coordsAtPos(editor.state.selection.from), 'Link URL');
			return true;
		}
		return (transient() || (!!panel && e.key === 'Escape')) && navigate(e);
	}

	const button = 'grid size-control shrink-0 place-items-center rounded-md hover:bg-hover pointer-coarse:size-11';
	const tone = (type: string) => active.includes(type) ? 'bg-accent-tint text-accent' : 'text-text-muted';
	const keep = (e: MouseEvent) => e.preventDefault();
</script>

{#snippet styles(tools: typeof inline)}
	{#each tools as tool (tool.type)}
		<button type="button" class="{button} {tone(tool.type)}" title={tool.label} aria-label={tool.label} aria-pressed={active.includes(tool.type)}
			onmousedown={keep} onclick={() => { tool.run(editor); editor.commands.focus(); }}><tool.icon class="size-icon-sm" /></button>
	{/each}
{/snippet}

{#snippet linkButton()}
	<button type="button" title="Link" aria-label="Link" aria-pressed={active.includes('link')} class="{button} {tone('link')}" onmousedown={keep}
		onclick={(e) => open(e.currentTarget.getBoundingClientRect(), 'Link URL')}><Link class="size-icon-sm" /></button>
{/snippet}

<div bind:this={toolbar} role="group" aria-label="Formatting" class="min-w-0 flex-1 items-center gap-0.5 overflow-x-auto overscroll-x-contain rounded-md border bg-card p-0.5 [scrollbar-width:thin] {pressing || panel || choosing ? 'flex' : 'hidden group-focus-within/editor:flex'}">
	<button type="button" class="{button} {tone('taskList')}" title="Checklist" aria-label="Checklist" aria-pressed={active.includes('taskList')}
		onmousedown={keep} onclick={() => editor.chain().focus().toggleTaskList().run()}><ListChecks class="size-icon-sm" /></button>
	<button type="button" class="{button} text-text-muted" title="More formatting (/)" aria-label="More formatting" aria-haspopup="dialog"
		onmousedown={keep} onclick={(e) => open(e.currentTarget.getBoundingClientRect())}><Ellipsis class="size-icon-sm" /></button>
	{#if attach}
		<button type="button" class="{button} text-text-muted" title="Attach files" aria-label="Attach files" onmousedown={keep} onclick={attach}><Paperclip class="size-icon-sm" /></button>
	{/if}
	{#if active.includes('listItem') || active.includes('taskItem')}
		<button type="button" class="{button} text-text-muted" title="Outdent" aria-label="Outdent" onmousedown={keep}
			onclick={() => editor.chain().focus().liftListItem(listItem(editor)!).run()}><IndentDecrease class="size-icon-sm" /></button>
		<button type="button" class="{button} text-text-muted" title="Indent" aria-label="Indent" onmousedown={keep}
			onclick={() => editor.chain().focus().sinkListItem(listItem(editor)!).run()}><IndentIncrease class="size-icon-sm" /></button>
	{/if}
	{#if active.includes('codeBlock')}
		<button type="button" class="shrink-0 rounded-md px-2 text-small hover:bg-hover" onmousedown={keep}
			onclick={(e) => open(e.currentTarget.getBoundingClientRect(), 'Code language')}>Code language</button>
	{/if}
	{#if !selection}
		{@render linkButton()}
		{@render styles(inline)}
	{/if}
	{@render styles(blocks)}
</div>

{#if selection && !panel}
	<Popup anchor={selection} tip role="group" aria-label="Format selection" class="z-50 flex rounded-lg border bg-card p-1 shadow-xl [position-area:block-start]">
		{@render styles(inline)}
		{@render linkButton()}
	</Popup>
{/if}

{#snippet choices()}
	<div bind:this={list} role="listbox" aria-label="Editor commands" class="max-h-[min(17rem,45dvh)] overflow-y-auto overscroll-contain p-1">
		{#each matches as item, i (item.label)}
			<button type="button" role="option" aria-selected={i === index} class="flex h-row w-full items-center rounded-inner px-2 text-left pointer-coarse:min-h-11 {i === index ? 'bg-hover' : ''}"
				onmousedown={keep} onmousemove={() => index = i} onclick={() => run(item)}>{item.label}</button>
		{:else}
			<span class="block px-2 py-3 text-text-muted">No matching commands</span>
		{/each}
	</div>
{/snippet}

{#if slash && matches.length}
	<Popup anchor={slash.anchor} class="z-50 w-56 rounded-lg border bg-card text-text shadow-xl">
		{@render choices()}
	</Popup>
{:else if panel}
	<Popover anchor={panel.anchor} label={field ?? 'Formatting commands'} class="w-64" onanchorscroll={followCaret} onclose={() => panel = undefined}>
		{#key field}
			<!-- Escape belongs to the whole picker, including its buttons and selects, before the outer draft form. -->
			<div class="flex flex-col gap-2 p-2" onkeydowncapture={(e) => { if (e.key === 'Escape') navigate(e); }}>
				{#if field === 'Image options'}
					<ImageOptions {editor} {close} />
				{:else}
					{#if field === 'Edit smart link'}
						{#if links.length > 1}
							<select aria-label="Smart link" class="h-control min-w-0 truncate rounded-md border bg-card px-2"
								value={index} onchange={(e) => { index = e.currentTarget.selectedIndex; query = links[index].url; display = links[index].kind; }}>
								{#each links as link, i (link.pos)}
									<option value={i}>{i + 1} · {link.kind} · {link.url}</option>
								{/each}
							</select>
						{/if}
					{/if}
					<input bind:this={input} type={field === 'Date' ? 'date' : 'text'} autocomplete="off" autocapitalize="off"
						inputmode={smart ? 'url' : undefined} readonly={selected?.structured}
						class="h-control min-w-0 rounded-md border px-2 outline-none focus:border-accent"
						aria-label={smart ? 'Smart link URL' : field ?? 'Search formatting'} placeholder={smart ? 'Smart link URL' : field ?? 'Search formatting…'} bind:value={query}
						onkeydown={navigate} oninput={() => { if (!field) index = 0; }} />
					{#if smart}
						{#if selected?.structured}
							<p class="text-small text-text-muted">Jira manages this address. Changing its display keeps the original data.</p>
						{/if}
						<div class="flex gap-0.5 rounded-md bg-hover p-0.5" role="group" aria-label="Link display">
							{#each modes as mode (mode)}
								<button type="button" class="h-control min-w-0 flex-1 rounded-inner text-small text-text-muted hover:text-text aria-pressed:bg-card aria-pressed:text-text pointer-coarse:min-h-11"
									aria-pressed={mode === display} onclick={() => display = mode}>{mode}</button>
							{/each}
						</div>
						{#if display === 'Embed'}<p class="text-small text-text-muted">Jiro shows a preview. Open the link to interact.</p>{/if}
						{#if stale}<p role="alert" class="text-small text-danger">The link changed. Reopen the picker.</p>{/if}
					{/if}
					{#if field}
						<div class="flex items-center justify-end gap-2">
							{#if hyperlink || (field === 'Link URL' && active.includes('link'))}
								<button type="button" class="mr-auto h-control rounded-md px-2 hover:bg-hover" onclick={() => { editor.chain().extendMarkRange('link').unsetLink().run(); close(); }}>Remove link</button>
							{/if}
							<button type="button" class="h-control rounded-md px-2 hover:bg-hover" onclick={close}>Cancel</button>
							<button type="button" class="h-control rounded-md bg-accent px-3 text-on-accent disabled:opacity-50" disabled={!valid} onclick={confirm}>Apply</button>
						</div>
					{:else}
						{@render choices()}
					{/if}
				{/if}
			</div>
		{/key}
	</Popover>
{/if}
