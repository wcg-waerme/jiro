<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import Paperclip from '@lucide/svelte/icons/paperclip';
	import X from '@lucide/svelte/icons/x';
	import { Editor } from '#lib/shared/components/editor/index.ts';
	import { toAdf, type Pm } from '#lib/shared/jira/adf.ts';
	import LockKeyhole from '@lucide/svelte/icons/lock-keyhole';
	import Mail from '@lucide/svelte/icons/mail';
	import { beginDraft, draftsFor, findPeople, open, sendCustomerDocument, postRequestComment, registerComposer, requestFiles, setRequestFiles, sameSession, type RequestAudience } from '#lib/modules/issue/model/index.ts';
	import type { Issue, Me } from '#lib/shared/jira/api.ts';

	let { issue, account, newest, form = $bindable(), hasDraft = $bindable(false), onerror }: {
		issue: Issue;
		account: Me;
		newest: boolean;
		form?: HTMLFormElement;
		hasDraft?: boolean;
		onerror: (e: unknown) => void;
	} = $props();

	// The parent mounts a fresh composer per ticket. Never carry the internal
	// text into a public reply when switching audience, even after a reload.
	const key = untrack(() => issue.key);
	const owner = untrack(() => account);
	const drafts = draftsFor(owner.site, owner.user.id);
	const slot = (target: RequestAudience | 'formatted') => `${key}:jsm:${target}`;
	function read(target: RequestAudience) {
		const value = drafts?.get()[slot(target)];
		return typeof value === 'string' ? value : '';
	}
	const bodies = $state({ internal: read('internal'), public: read('public') });
	const errors = $state({ internal: '', public: '' });
	let audience = $state<RequestAudience>('internal');
	const saved = drafts?.get()[slot('formatted')];
	const empty = (): Pm => ({ type: 'doc', content: [{ type: 'paragraph' }] });
	let doc = $state<Pm>(typeof saved === 'object' ? saved : empty());
	let formatted = $state(owner.kind === 'cloud' && !!saved && !requestFiles.get()[key]?.public.length);
	const rich = $derived(audience === 'public' && formatted);
	const documentBody = $derived(toAdf(doc));
	let picker = $state<HTMLInputElement>();
	const files = $derived($requestFiles[key] ?? { internal: [], public: [] });
	const staged = $derived(files.internal.length + files.public.length);
	let sending = $state(false);
	let fileHint = $state(false);
	let mounted = true;
	onDestroy(() => (mounted = false));
	for (const target of ['internal', 'public'] as const) {
		onDestroy(registerComposer(owner.site, owner.user.id, slot(target), {
			read: () => bodies[target],
			replace: (v) => (bodies[target] = typeof v === 'string' ? v : '')
		}));
	}
	onDestroy(registerComposer(owner.site, owner.user.id, slot('formatted'), {
		read: () => doc,
		replace: (value) => (doc = typeof value === 'object' ? value : empty())
	}));
	function editDocument(value: Pm) {
		doc = value;
		if (sameSession(owner)) drafts?.setKey(slot('formatted'), toAdf(value) ? value : undefined);
	}

	// Another tab can edit, send or discard a draft while this editor is hidden.
	// Opening a composer must never write an older snapshot over that newer state.
	function refreshReply() {
		const latest = draftsFor(owner.site, owner.user.id)?.get();
		const richDraft = latest?.[slot('formatted')];
		const plainDraft = latest?.[slot('public')];
		doc = typeof richDraft === 'object' ? richDraft : empty();
		bodies.public = typeof plainDraft === 'string' ? plainDraft : '';
	}

	function selectAudience(target: RequestAudience) {
		if (target === audience || !sameSession(owner)) return;
		if (target === 'public') refreshReply();
		else bodies.internal = read('internal');
		audience = target;
	}
	const hasText = $derived(rich ? !!documentBody : !!bodies[audience].trim());
	$effect(() => {
		hasDraft = hasText || !!staged || !!documentBody || !!bodies.public || !!bodies.internal;
	});

	// Workflow failures can restore a separate plain-text reply. Never overwrite it
	// or silently flatten formatting to satisfy JSM's string-only attachment field.
	function toggleFormat() {
		if (!sameSession(owner)) return;
		refreshReply();
		if (formatted && documentBody && !bodies.public && doc.content?.every((p) => p.type === 'paragraph' &&
			(p.content ?? []).every((node) => node.type === 'text' && !node.marks?.length))) {
			// A simple paragraph draft can travel back to the file composer losslessly.
			const plain = doc.content.map((p) => (p.content ?? []).map((node) => node.text).join('')).join('\n');
			if (plain.trim()) {
				write(plain);
				if (JSON.stringify(drafts?.get()[slot('formatted')]) === JSON.stringify(doc)) drafts?.setKey(slot('formatted'), undefined);
				doc = empty();
			}
		} else if (!formatted && !documentBody && bodies.public.trim()) {
			const value = bodies.public;
			doc = { type: 'doc', content: value.split('\n').map((text) => ({
				type: 'paragraph', content: text ? [{ type: 'text', text }] : []
			})) };
			drafts?.setKey(slot('formatted'), $state.snapshot(doc));
			if (drafts?.get()[slot('public')] === value) drafts?.setKey(slot('public'), undefined);
			bodies.public = '';
		}
		formatted = !formatted;
		fileHint = false;
	}

	function stage(list: FileList | null, event?: Event) {
		if (!list?.length) return;
		event?.preventDefault();
		event?.stopPropagation();
		if (sending) return;
		if (rich) {
			fileHint = true;
			return;
		}
		setRequestFiles(owner, key, audience, [...files[audience], ...list]);
	}
	function write(value: string) {
		bodies[audience] = value;
		if (sameSession(owner)) drafts?.setKey(slot(audience), value.trim() ? value : undefined);
	}

	async function send() {
		const target = audience;
		const text = bodies[target];
		const attachments = [...files[target]];
		if (sending || (!hasText && !attachments.length) || !sameSession(owner) || issue.key !== key) return;
		const finish = beginDraft(owner.site, owner.user.id, slot(rich ? 'formatted' : target), rich ? doc : text);
		if (!finish) return;
		sending = true;
		errors[target] = '';
		try {
			if (rich && documentBody) await sendCustomerDocument(issue, owner, documentBody);
			else await postRequestComment(issue, owner, target, text, attachments);
			finish(sameSession(owner));
			if (attachments.length) {
				const current = requestFiles.get()[key]?.[target] ?? [];
				setRequestFiles(owner, key, target, current.filter((file) => !attachments.includes(file)));
			}
			if (rich) formatted = false;
			fileHint = false;
			audience = 'internal';
			if (sameSession(owner)) await open(key, true);
		} catch (e) {
			finish(false);
			if (mounted) errors[target] = (e as Error).message;
			else if (sameSession(owner)) onerror(e);
		} finally {
			sending = false;
		}
	}
</script>

<form onpastecapture={(e) => stage(e.clipboardData?.files ?? null, e)}
	ondragover={(e) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); }}
	ondropcapture={(e) => stage(e.dataTransfer?.files ?? null, e)}
	bind:this={form} class:order-last={!newest} aria-busy={sending}
	class="flex min-w-0 flex-col gap-2 rounded-lg border p-2 ring-within {audience === 'internal' ? 'bg-warning/5' : 'bg-card'}"
	onsubmit={(e) => (e.preventDefault(), send())}>
	<div role="group" aria-label="Message visibility" class="grid grid-cols-2 gap-1 text-small">
		{#each ['internal', 'public'] as const as target (target)}
			<button type="button" aria-pressed={audience === target} disabled={sending}
				class="flex min-h-control items-center justify-center gap-1 rounded-md p-1 text-text-muted hover:text-text aria-pressed:bg-accent-tint aria-pressed:font-medium aria-pressed:text-text pointer-coarse:min-h-11"
				onclick={() => selectAudience(target)}>
				{#if target === 'internal'}
					<LockKeyhole class="size-icon-sm shrink-0" />Internal note
				{:else}
					<Mail class="size-icon-sm shrink-0" />Reply to customer
				{/if}
				{#if (bodies[target].trim() || files[target].length || (target === 'public' && documentBody)) && audience !== target}<span class="size-1.5 shrink-0 rounded-full bg-link" title="Unsent draft"></span>{/if}
			</button>
		{/each}
	</div>
	<p class="px-1 text-small text-text-muted">{audience === 'internal' ? 'Hidden from customers.' : 'Visible to customers. Jira handles notifications.'}</p>
	{#if rich}
		<div inert={sending}>
			<Editor class="min-h-16 px-1" content={doc} onchange={editDocument} people={findPeople} placeholder="Write a formatted reply…" onsubmit={send} />
		</div>
	{:else}
		<textarea
			class="field-sizing-content min-h-16 w-full resize-none bg-transparent px-1 text-text outline-none placeholder:text-text-faint"
			placeholder={audience === 'internal' ? 'Write an internal note…' : 'Write a customer reply…'}
			aria-label={audience === 'internal' ? 'Internal note' : 'Customer reply'}
			readonly={sending}
			value={bodies[audience]} oninput={(e) => write(e.currentTarget.value)}
			onkeydown={(e) => !e.isComposing && e.key === 'Enter' && (e.metaKey || e.ctrlKey) && (e.preventDefault(), send())}
		></textarea>
		<input hidden type="file" multiple bind:this={picker} aria-label="Request attachments"
			onchange={(e) => { stage(e.currentTarget.files); e.currentTarget.value = ''; }} />
		{#each files[audience] as file, i}
			<div class="flex min-w-0 items-center gap-1 rounded-md border px-2 text-small">
				<Paperclip class="size-icon-sm shrink-0" />
				<span class="min-w-0 flex-1 truncate" title={file.name}>{file.name}</span>
				<button type="button" class="grid size-7 place-items-center rounded-md hover:bg-hover pointer-coarse:size-11"
					disabled={sending} aria-label={'Remove ' + file.name} onclick={() => setRequestFiles(owner, key, audience, files[audience].filter((_, index) => index !== i))}>
					<X class="size-icon-sm" />
				</button>
			</div>
		{/each}
		{#if files[audience].length}<p class="px-1 text-small text-text-muted">Files stay in this tab until sent.</p>{/if}
	{/if}
	{#if rich && fileHint}<p class="px-1 text-small text-text-muted" role="status">Switch to plain text to attach files. Formatting stays in a separate draft.</p>{/if}
	{#if errors[audience]}<p class="px-1 text-small text-danger" role="alert">{errors[audience]}</p>{/if}
	<div class="flex flex-wrap items-center justify-end gap-2">
		<div class="mr-auto flex items-center gap-1 text-small text-text-muted">
			{#if !rich}
				<button type="button" aria-label="Attach files" title="Attach files" disabled={sending}
					class="grid size-7 place-items-center rounded-md hover:bg-hover pointer-coarse:size-11" onclick={() => picker?.click()}>
					<Paperclip class="size-icon-sm" />
				</button>
			{/if}
			{#if audience === 'internal'}
				<a href="{owner.site}/browse/{key}" target="_blank" rel="noreferrer" class="rounded-md px-1 py-1 hover:bg-hover">Format in Jira</a>
			{:else if owner.kind === 'cloud' && !files.public.length}
				<button type="button" disabled={sending}
					class="min-h-control rounded-md px-1 hover:bg-hover pointer-coarse:min-h-11" onclick={toggleFormat}>
					{rich ? 'Plain text' : 'Format reply'}{(rich ? bodies.public.trim() : documentBody) ? ' · draft' : ''}
				</button>
			{/if}
		</div>
		{#if hasText}<span class="mr-auto px-1 text-small text-text-muted">Draft in this browser</span>{/if}
		<button class="min-h-control rounded-md bg-accent px-3 text-on-accent hover:opacity-90 disabled:opacity-50 pointer-coarse:min-h-11" disabled={sending || (!hasText && !files[audience].length)}>
			{sending ? 'Sending…' : audience === 'internal' ? 'Save internal note' : 'Send reply'}
		</button>
	</div>
</form>
