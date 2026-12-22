<script lang="ts">
	import { onDestroy, tick, untrack } from 'svelte';
	import Paperclip from '@lucide/svelte/icons/paperclip';
	import X from '@lucide/svelte/icons/x';
	import { Editor } from '#lib/shared/components/editor/index.ts';
	import { clipboardFiles } from '#lib/shared/components/editor/clipboard.ts';
	import { plainDocument, toAdf, type Pm } from '#lib/shared/jira/adf.ts';
	import LockKeyhole from '@lucide/svelte/icons/lock-keyhole';
	import Mail from '@lucide/svelte/icons/mail';
	import { beginDraft, draftsFor, findPeople, linkedIssue, open, sendCustomerDocument, postRequestComment, registerComposer, requestFiles, setRequestFiles, sameSession, type RequestAudience } from '#lib/modules/issue/model/index.ts';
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
	// Older drafts and failed transitions keep a separate plain text slot.
	const cloudReply = $derived(audience === 'public' && owner.kind === 'cloud');
	let fromText = $state(false);
	let revision = $state(0);
	const documentBody = $derived(toAdf(doc));
	const content = $derived(fromText ? plainDocument(bodies.public) : doc);

	// Only plain paragraphs and explicit line breaks round-trip through JSM's
	// text field. Keep links, mentions, lists and other formatting in ADF.
	function plainText(value: Pm): string | undefined {
		const lines: string[] = [];
		for (const p of value.content ?? []) {
			if (p.type !== 'paragraph' || p.attrs?.adf?.marks?.length) return;
			let line = '';
			for (const node of p.content ?? []) {
				if (node.marks?.length) return;
				if (node.type === 'text') line += node.text ?? '';
				else if (node.type === 'hardBreak') line += '\n';
				else return;
			}
			lines.push(line);
		}
		return lines.join('\n');
	}
	const useDocument = $derived(cloudReply && !fromText);
	const message = $derived(useDocument ? plainText(doc) : bodies[audience]);
	let picker = $state<HTMLInputElement>();
	const files = $derived($requestFiles[key] ?? { internal: [], public: [] });
	const staged = $derived(files.internal.length + files.public.length);
	let sending = $state(false);
	let expanded = $state(false);
	const formatted = $derived(message === undefined);
	const attachmentHint = 'Use plain text to attach files to a customer reply.';
	let blockedFile = $state(false);
	// A tab can reopen a draft formatted elsewhere with files still staged here.
	// Keep both visible in that case, and never flatten the restored document.
	const conflict = $derived(formatted && files.public.length > 0);
	const richEditor = $derived(cloudReply && (!files.public.length || conflict));
	let mounted = true;
	onDestroy(() => (mounted = false));
	for (const target of ['internal', 'public'] as const) {
		onDestroy(registerComposer(owner.site, owner.user.id, slot(target), {
			read: () => bodies[target],
			replace: (v) => {
				bodies[target] = typeof v === 'string' ? v : '';
				if (target === 'public' && fromText) revision++;
			}
		}));
	}
	onDestroy(registerComposer(owner.site, owner.user.id, slot('formatted'), {
		read: () => doc,
		replace: (value) => {
			doc = typeof value === 'object' ? value : empty();
			revision++;
		}
	}));
	function editDocument(value: Pm) {
		doc = value;
		if (!formatted) blockedFile = false;
		if (!sameSession(owner)) return;
		drafts?.setKey(slot('formatted'), toAdf(value) ? value : undefined);
		if (fromText) {
			const latest = draftsFor(owner.site, owner.user.id);
			if (latest?.get()[slot('public')] === bodies.public) latest.setKey(slot('public'), undefined);
			bodies.public = '';
			fromText = false;
		}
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

	async function selectAudience(target: RequestAudience) {
		if (sending || !sameSession(owner)) return;
		expanded = true;
		if (target !== audience) {
			blockedFile = false;
			if (target === 'public') {
				refreshReply();
				fromText = !documentBody && !!bodies.public;
			} else bodies.internal = read('internal');
			audience = target;
		}
		await tick();
		form?.querySelector<HTMLElement>('[contenteditable=true], textarea')?.focus({ preventScroll: true });
	}
	const hasText = $derived(message === undefined ? !!documentBody : !!message.trim());
	const canSend = $derived(!sending && !conflict && !(formatted && blockedFile) && (hasText || files[audience].length > 0));
	const compact = $derived(!expanded && audience === 'internal' && !sending && !errors.internal && !hasDraft);
	$effect(() => {
		hasDraft = !!staged || !!documentBody || !!bodies.public || !!bodies.internal;
	});

	async function stage(list: FileList | null, event?: Event) {
		if (!list?.length) return;
		event?.preventDefault();
		event?.stopPropagation();
		if (sending) return;
		if (formatted) {
			blockedFile = true;
			return;
		}
		const switching = richEditor;
		setRequestFiles(owner, key, audience, [...files[audience], ...list]);
		if (switching) {
			await tick();
			if (cloudReply) form?.querySelector('textarea')?.focus({ preventScroll: true });
		}
	}
	function write(value: string) {
		// Editing with attachments changes the input, never the active draft slot.
		if (useDocument) return editDocument(plainDocument(value));
		bodies[audience] = value;
		if (sameSession(owner)) drafts?.setKey(slot(audience), value.trim() ? value : undefined);
	}

	async function send() {
		const target = audience;
		const text = message;
		const attachments = [...files[target]];
		if (!canSend || !sameSession(owner) || issue.key !== key) return;
		const finish = beginDraft(owner.site, owner.user.id, slot(useDocument ? 'formatted' : target), useDocument ? doc : bodies[target]);
		if (!finish) return;
		sending = true;
		errors[target] = '';
		try {
			if (text !== undefined) await postRequestComment(issue, owner, target, text, attachments);
			else if (target === 'public' && documentBody && !attachments.length) await sendCustomerDocument(issue, owner, documentBody);
			else throw new Error('Review this reply before sending.');
			finish(sameSession(owner));
			if (attachments.length) {
				const current = requestFiles.get()[key]?.[target] ?? [];
				setRequestFiles(owner, key, target, current.filter((file) => !attachments.includes(file)));
			}
			fromText = false;
			expanded = false;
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

<form onpastecapture={(e) => stage(clipboardFiles(e.clipboardData), e)}
	ondragover={(e) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); }}
	ondropcapture={(e) => stage(e.dataTransfer?.files ?? null, e)}
	bind:this={form} class:order-last={!newest} aria-busy={sending}
	class="flex min-w-0 gap-1 rounded-lg border px-1.5 py-1 ring-within {compact ? 'flex-row-reverse items-center' : 'flex-col'} {audience === 'internal' ? 'bg-warning/5' : 'bg-card'}"
	onsubmit={(e) => (e.preventDefault(), send())}>
	<div role="group" aria-label="Message visibility" class="grid shrink-0 grid-cols-2 gap-1 text-small">
		{#each ['internal', 'public'] as const as target (target)}
			<button type="button" aria-pressed={audience === target} disabled={sending} title={target === 'internal' ? 'Internal note' : 'Reply to customer'}
				class:size-control={compact}
				class="flex min-h-control items-center justify-center gap-1 rounded-md p-1 text-text-muted hover:text-text aria-pressed:bg-accent-tint aria-pressed:font-medium aria-pressed:text-text pointer-coarse:min-h-11"
				onclick={() => selectAudience(target)}>
				{#if target === 'internal'}
					<LockKeyhole class="size-icon-sm shrink-0" /><span class:sr-only={compact}>Internal note</span>
				{:else}
					<Mail class="size-icon-sm shrink-0" /><span class:sr-only={compact}>Reply to customer</span>
				{/if}
				{#if (bodies[target].trim() || files[target].length || (target === 'public' && documentBody)) && audience !== target}<span class="size-1.5 shrink-0 rounded-full bg-link" title="Unsent draft"></span>{/if}
			</button>
		{/each}
	</div>
	{#snippet attach()}
		<button type="button" aria-label="Attach files" title={formatted ? attachmentHint : 'Attach files'} disabled={sending || formatted}
			class="grid size-7 shrink-0 place-items-center rounded-md text-text-muted enabled:hover:bg-hover disabled:opacity-40 pointer-coarse:size-11" onclick={() => picker?.click()}>
			<Paperclip class="size-icon-sm" />
		</button>
	{/snippet}
	{#snippet sendButton()}
		<button type="submit" class="min-h-control shrink-0 rounded-md bg-accent px-2.5 text-small font-medium text-on-accent hover:opacity-90 disabled:opacity-50 pointer-coarse:min-h-11" disabled={!canSend}>
			{sending ? 'Sending…' : audience === 'internal' ? 'Save internal note' : 'Send reply'}
		</button>
	{/snippet}
	{#if richEditor}
		<div class="min-w-0" inert={sending}>
			{#key revision}
				<Editor class="min-h-control px-1 [&_.tiptap]:py-1 pointer-coarse:[&_.tiptap]:py-2.5" {content} onchange={editDocument} people={findPeople} {linkedIssue} label="Customer reply" placeholder="Write a customer reply…" onsubmit={send}>
					{#snippet submit()}
						{@render attach()}
						{@render sendButton()}
					{/snippet}
				</Editor>
			{/key}
		</div>
	{:else}
		<textarea rows="1"
			class="field-sizing-content min-h-control w-full min-w-0 resize-none bg-transparent px-1 py-1 text-text outline-none placeholder:text-text-faint pointer-coarse:py-2.5"
			placeholder={audience === 'internal' ? 'Write an internal note…' : 'Write a customer reply…'}
			aria-label={audience === 'internal' ? 'Internal note' : 'Customer reply'}
			readonly={sending}
			onfocus={() => (expanded = true)}
			value={message} oninput={(e) => write(e.currentTarget.value)}
			onkeydown={(e) => !e.isComposing && e.key === 'Enter' && (e.metaKey || e.ctrlKey) && (e.preventDefault(), send())}
		></textarea>
	{/if}
	{#if cloudReply && !fromText && bodies.public}
		<p class="px-1 text-small text-text-muted" role="status">
			{#if documentBody}Another unsent reply is saved separately.
			{:else}<button type="button" class="text-link hover:underline" disabled={sending} onclick={() => { fromText = true; revision++; }}>Resume other unsent reply</button>{/if}
		</p>
	{/if}
	<input hidden type="file" multiple bind:this={picker} aria-label="Request attachments" disabled={sending || formatted}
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
	{#if files[audience].length}
		<p class="px-1 text-small text-text-muted">{#if cloudReply && !conflict}Replies with files use plain text. {/if}Files stay in this tab until sent.</p>
	{/if}
	{#if conflict}
		<p class="px-1 text-small text-warning" role="alert">
			Remove the files or formatting, or <a class="underline" href="{owner.site}/browse/{key}" target="_blank" rel="noreferrer">write this reply in Jira</a> to send both.
		</p>
	{:else if formatted && blockedFile}
		<p class="px-1 text-small text-warning" role="alert">
			No files added. {attachmentHint}
			<button type="button" class="min-h-control underline pointer-coarse:min-h-11" onclick={() => (blockedFile = false)}>Dismiss</button>
		</p>
	{/if}
	{#if errors[audience]}<p class="px-1 text-small text-danger" role="alert">{errors[audience]}</p>{/if}
	{#if !compact && !richEditor}
		<div class="flex min-w-0 items-center justify-between gap-1">
			{@render attach()}
			{@render sendButton()}
		</div>
	{/if}
	{#if hasText}<span class="px-1 text-small text-text-muted">Draft in this browser</span>{/if}
</form>
