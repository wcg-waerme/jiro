<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import LockKeyhole from '@lucide/svelte/icons/lock-keyhole';
	import Mail from '@lucide/svelte/icons/mail';
	import { beginDraft, draftsFor, open, postRequestComment, registerComposer, sameSession, type RequestAudience } from '#lib/modules/issue/model/index.ts';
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
	const slot = (target: RequestAudience) => `${key}:jsm:${target}`;
	function read(target: RequestAudience) {
		const value = drafts?.get()[slot(target)];
		return typeof value === 'string' ? value : '';
	}
	const bodies = $state({ internal: read('internal'), public: read('public') });
	const errors = $state({ internal: '', public: '' });
	let audience = $state<RequestAudience>('internal');
	let sending = $state(false);
	let mounted = true;
	onDestroy(() => (mounted = false));
	for (const target of ['internal', 'public'] as const) {
		onDestroy(registerComposer(owner.site, owner.user.id, slot(target), {
			read: () => bodies[target],
			replace: (v) => (bodies[target] = typeof v === 'string' ? v : '')
		}));
	}
	$effect(() => {
		hasDraft = !!bodies[audience].trim();
	});
	function write(value: string) {
		bodies[audience] = value;
		if (sameSession(owner)) drafts?.setKey(slot(audience), value.trim() ? value : undefined);
	}

	async function send() {
		const target = audience;
		const text = bodies[target];
		if (sending || !text.trim() || !sameSession(owner) || issue.key !== key) return;
		const finish = beginDraft(owner.site, owner.user.id, slot(target), text);
		if (!finish) return;
		sending = true;
		errors[target] = '';
		try {
			await postRequestComment(issue, owner, target, text);
			finish(sameSession(owner));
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

<form bind:this={form} class:order-last={!newest} aria-busy={sending}
	class="flex min-w-0 flex-col gap-2 rounded-lg border p-2 ring-within {audience === 'internal' ? 'bg-warning/5' : 'bg-card'}"
	onsubmit={(e) => (e.preventDefault(), send())}>
	<div role="group" aria-label="Message visibility" class="grid grid-cols-2 gap-1 text-small">
		{#each ['internal', 'public'] as const as target (target)}
			<button type="button" aria-pressed={audience === target} disabled={sending}
				class="flex min-h-control items-center justify-center gap-1 rounded-md p-1 text-text-muted hover:text-text aria-pressed:bg-accent-tint aria-pressed:font-medium aria-pressed:text-text pointer-coarse:min-h-11"
				onclick={() => (audience = target)}>
				{#if target === 'internal'}
					<LockKeyhole class="size-icon-sm shrink-0" />Internal note
				{:else}
					<Mail class="size-icon-sm shrink-0" />Reply to customer
				{/if}
				{#if bodies[target].trim() && audience !== target}<span class="size-1.5 shrink-0 rounded-full bg-link" title="Unsent draft"></span>{/if}
			</button>
		{/each}
	</div>
	<p class="px-1 text-small text-text-muted">{audience === 'internal' ? 'Hidden from customers.' : 'Visible to customers. Jira handles notifications.'}</p>
	<textarea
		class="field-sizing-content min-h-16 w-full resize-none bg-transparent px-1 text-text outline-none placeholder:text-text-faint"
		placeholder={audience === 'internal' ? 'Write an internal note…' : 'Write a customer reply…'}
		aria-label={audience === 'internal' ? 'Internal note' : 'Customer reply'}
		readonly={sending}
		value={bodies[audience]} oninput={(e) => write(e.currentTarget.value)}
		onkeydown={(e) => !e.isComposing && e.key === 'Enter' && (e.metaKey || e.ctrlKey) && (e.preventDefault(), send())}
	></textarea>
	{#if errors[audience]}<p class="px-1 text-small text-danger" role="alert">{errors[audience]}</p>{/if}
	<div class="flex flex-wrap items-center justify-end gap-2">
		{#if hasDraft}<span class="mr-auto px-1 text-small text-text-muted">Draft in this browser</span>{/if}
		<button class="min-h-control rounded-md bg-accent px-3 text-on-accent hover:opacity-90 disabled:opacity-50 pointer-coarse:min-h-11" disabled={sending || !bodies[audience].trim()}>
			{sending ? 'Sending…' : audience === 'internal' ? 'Save internal note' : 'Send reply'}
		</button>
	</div>
</form>
