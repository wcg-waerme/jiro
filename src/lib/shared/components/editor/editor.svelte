<script lang="ts" module>
	import { Editor, generateHTML } from '@tiptap/core';
	import type { SuggestionProps } from '@tiptap/suggestion';
	import { toPm, type Adf, type File as Attached, type Pm } from '#lib/shared/jira/adf.ts';
	import { clipboardSerializer, extensions, type Person } from './schema.ts';
	import './editor.css';

	// A browser can copy selectable comment HTML directly, bypassing the editor serializer.
	// Keep local issue previews out of this DOM, including collapsed drafts.
	const schema = extensions();
	export const html = (adf: Adf | null, files?: Attached[], missingHref?: string) =>
		generateHTML(toPm(adf, files, missingHref), schema);
</script>

<script lang="ts">
	import { onDestroy, onMount, untrack, type Snippet } from 'svelte';
	import type { Transaction } from '@tiptap/pm/state';
	import type { LinkedIssue } from './smart-link.ts';
	import Formatting from './formatting.svelte';
	import { clipboardFiles, clipboardHTML, pasteAdf } from './clipboard.ts';
	import type { User } from '#lib/shared/jira/api.ts';
	import { Avatar } from '#lib/shared/components/avatar/index.ts';
	import { Popup } from '#lib/shared/components/popup/index.ts';

	/**
	 * Tiptap over a Tiptap JSON document. `onsave` gets it on blur and 800 ms into typing, only when it changed; `doc`
	 * follows every keystroke (a composer binds it); ⌘↩ calls `onsubmit`; `people` finds whom `@` mentions.
	 */
	let {
		content,
		doc = $bindable(),
		placeholder = '',
		label,
		people,
		linkedIssue,
		upload,
		uploading = $bindable(0),
		onsave,
		onchange,
		onsubmit,
		submit,
		class: cls = ''
	}: {
		content: Pm;
		doc?: Pm;
		placeholder?: string;
		label?: string;
		linkedIssue?: LinkedIssue;
		people?: (query: string, early?: (cached: User[]) => void) => Promise<User[]>;
		/** Attaches pasted or dropped files and answers the nodes that show them, put in at the cursor. */
		upload?: (files: File[]) => Promise<Pm[]>;
		uploading?: number;
		/** A user edit, never initial hydration or a refreshed document. */
		onchange?: (doc: Pm) => void;
		onsave?: (doc: Pm) => Promise<boolean>;
		onsubmit?: () => void;
		/** A composer's send action stays outside the scrolling formatting tools. */
		submit?: Snippet;
		class?: string;
	} = $props();

	let formatting = $state<Formatting>();
	let picker = $state<HTMLInputElement>();
	let choosing = $state(false);
	let host: HTMLDivElement;
	let editor = $state.raw<Editor>();
	// the document as Jira has it, as far as this editor knows: saved only when the editor's differs from it
	let baseline = '';
	let timer: ReturnType<typeof setTimeout> | undefined;

	// the `@` menu: Tiptap's suggestion drives it, this renders it
	let menu = $state.raw<SuggestionProps<Person, Person> | null>(null);
	let found = $state.raw<User[]>([]);
	let index = $state(0);
	// the `@` query asked last: answers to the ones before it come too late
	let asked = 0;
	const pick = (u: User | undefined) => u && menu?.command({ id: u.id, label: u.name });

	// Insert before the draft, even if some of its text is selected. Keep undo, the
	// active document and any upload positions in the same Tiptap instance.
	export function prependLink(text: string, href: string) {
		if (!editor || editor.isDestroyed) return;
		const first = editor.state.doc.firstChild;
		if (first?.textContent !== text || !first.firstChild?.marks.some((m) => m.type.name === 'link' && m.attrs.href === href)) {
			editor.commands.insertContentAt(0, {
				type: 'paragraph', content: [{ type: 'text', text, marks: [{ type: 'link', attrs: { href } }] }]
			}, { updateSelection: false });
		}
		editor.commands.focus('end');
	}

	function save() {
		clearTimeout(timer);
		if (!editor || !onsave) return;
		const json = JSON.stringify(editor.getJSON());
		if (json === baseline) return;
		const before = baseline;
		baseline = json;
		onsave(editor.getJSON()).then((ok) => {
			if (ok || !editor || editor.isDestroyed || baseline !== json) return;
			baseline = before;
			// A tick leaves Tiptap focused, so the usual sync skips Jira's rollback. Never erase typed text.
			const withoutTicks = (s: string) => JSON.stringify(JSON.parse(s), (key, value) => key === 'checked' ? undefined : value);
			if (JSON.stringify(editor.getJSON()) === json && withoutTicks(before) === withoutTicks(json)) {
				editor.commands.setContent(JSON.parse(before), { emitUpdate: false });
			}
		});
	}

	// Preserve the insertion point across slow uploads and intervening edits, without replacing a later selection.
	function files(data: FileList | null, drop?: number) {
		const list = Array.from(data ?? []);
		const e = editor;
		if (!e || !upload || !list.length) return false;
		let pos = drop ?? e.state.selection.to;
		const map = ({ transaction }: { transaction: Transaction }) => {
			pos = transaction.mapping.map(pos, -1);
		};
		e.on('transaction', map);
		uploading++;
		upload(list)
			.then((nodes) => {
				if (!nodes.length || e.isDestroyed) return;
				const here = e.isFocused && (drop !== undefined || e.state.selection.to === pos);
				const cursor = e.state.doc.resolve(pos);
				// Leave somewhere to type after a picture at the end of the document.
				if (cursor.parent.isTextblock && pos === e.state.doc.content.size - 1) nodes = [...nodes, { type: 'paragraph' }];
				e.commands.insertContentAt(pos, nodes, { updateSelection: here });
			})
			.finally(() => {
				e.off('transaction', map);
				uploading--;
			});
		return true;
	}

	function picked() {
		if (!picker) return;
		choosing = false;
		files(picker.files);
		picker.value = '';
		editor?.commands.focus();
	}

	onMount(() => {
		editor = new Editor({
			element: host,
			extensions: extensions(
				placeholder,
				people && {
					// the users come as `found`: Tiptap's items are the mention's attrs, a User carries the avatar too
					// the cached people as the query is typed, Jira's added when they come; an answer to an older query is dropped
					items: ({ query }) => {
						const n = ++asked;
						const show = (u: User[], first = false) => {
							if (n !== asked) return;
							found = u;
							index = first ? 0 : Math.min(index, Math.max(0, u.length - 1));
						};
						people(query, (u) => show(u, true)).then((u) => show(u));
						return [];
					},
					render: () => ({
						onStart: (p) => (menu = p),
						onUpdate: (p) => (menu = p),
						onExit: () => ((menu = null), (found = []), asked++),
						onKeyDown: ({ event }) => {
							if (!found.length) return false;
							if (event.key === 'ArrowDown' || event.key === 'ArrowUp') index = (index + (event.key === 'ArrowDown' ? 1 : found.length - 1)) % found.length;
							else if (event.key === 'Enter' || event.key === 'Tab') pick(found[index]);
							else if (event.key === 'Escape') {event.stopPropagation(); menu = null;}
							else return false;
							return true;
						}
					})
				},
				linkedIssue
			),
			content,
			editorProps: {
				attributes: label ? { role: 'textbox', 'aria-label': label, 'aria-multiline': 'true' } : undefined,
				handleKeyDown: (_v, e) => {
					if (e.isComposing) return false;
					if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && onsubmit) {
						if (!uploading && !formatting?.transient()) {
							save();
							onsubmit();
						}
						return true;
					}
					return formatting?.keydown(e) ?? false;
				},
				clipboardSerializer: clipboardSerializer(),
				transformPastedHTML: clipboardHTML,
				handlePaste: (v, e) => pasteAdf(v, e.clipboardData) || files(clipboardFiles(e.clipboardData)),
				handleDrop: (v, e) => files(e.dataTransfer?.files ?? null, v.posAtCoords({ left: e.clientX, top: e.clientY })?.pos)
			},
			onUpdate: ({ editor: e }) => {
				doc = e.getJSON();
				onchange?.(doc);
				clearTimeout(timer);
				timer = setTimeout(() => { if (!formatting?.transient()) save(); }, 800);
			},
			onBlur: save
		});
		baseline = JSON.stringify(editor.getJSON());
		doc = editor.getJSON();
	});

	// Jira's copy changed (a sync, another tab): shown unless it is being edited here
	$effect(() => {
		const e = editor;
		const next = content;
		if (!e || untrack(() => choosing || uploading || formatting?.editing()) || JSON.stringify(e.getJSON()) !== baseline) return;
		const before = baseline;
		function refresh() {
			if (!e || e.isDestroyed || e.isFocused || choosing || uploading || formatting?.editing() ||
				baseline !== before || JSON.stringify(e.getJSON()) !== before) return;
			e.commands.setContent(next, { emitUpdate: false });
			baseline = JSON.stringify(e.getJSON());
		}
		if (!e.isFocused) return untrack(refresh);
		// A media lookup can finish while the description has focus. Recheck on blur,
		// but never replace edits typed since the lookup or a newer server revision.
		e.on('blur', refresh);
		return () => { e.off('blur', refresh); };
	});

	onDestroy(() => {
		save();
		editor?.destroy();
	});

	// Anchor to the live mention. Focusing a reply reveals the toolbar and can scroll the line
	// between measuring its rectangle and the very next paint.
	const id = $props.id();
	const mention = '--mention-' + id;
	const at = $derived(menu?.decorationNode ? mention : menu?.clientRect?.());
</script>

<div class="group/editor min-w-0">
	<div bind:this={host} style:--mention={mention} class="[&_[data-decoration-id]]:[anchor-name:var(--mention)] {cls} {uploading ? 'opacity-60' : ''}" aria-busy={uploading > 0}></div>
	{#if editor}
		{#if upload}
			<input bind:this={picker} type="file" multiple hidden aria-label="Insert attachments" onchange={picked} oncancel={picked} />
		{/if}
		<div class="sticky bottom-0 z-10 flex min-w-0 items-center justify-end gap-1">
			<Formatting bind:this={formatting} {editor} {choosing} attach={upload && (() => { choosing = true; picker?.click(); })} />
			{@render submit?.()}
		</div>
	{/if}
</div>

{#if menu && at && found.length}
	<!-- at the caret: under it, above when the window ends first -->
	<Popup anchor={at} class="z-50 flex max-h-72 w-60 flex-col overflow-y-auto rounded-lg border bg-card p-1 shadow-xl" role="listbox">
		{#each found as u, i (u.id)}
			<!-- mousedown: a click would blur the editor first and end the suggestion -->
			<button type="button" class="flex h-control w-full shrink-0 items-center gap-2 rounded-inner px-2 text-left text-text {i === index ? 'bg-hover' : ''}" role="option" aria-selected={i === index} onmousedown={(e) => (e.preventDefault(), pick(u))} onmouseenter={() => (index = i)}>
				<Avatar user={u} /><span class="truncate">{u.name}</span>
			</button>
		{/each}
	</Popup>
{/if}
