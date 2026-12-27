<script lang="ts">
	import { onMount } from 'svelte';
	import BookOpen from '@lucide/svelte/icons/book-open';
	import X from '@lucide/svelte/icons/x';
	import { features, me, revalidate } from '#lib/modules/session/model/index.ts';
	import { sameSession } from '#lib/modules/issue/model/index.ts';
	import type { ConfluencePreview } from '#lib/shared/jira/confluence.ts';

	let { id, owner, onclose }: { id: string; owner: HTMLButtonElement; onclose: () => void } = $props();
	const account = me.get();
	const controller = new AbortController();
	let dialog: HTMLDialogElement;
	let page = $state.raw<ConfluencePreview>();
	let failed = $state(false);

	function clear() {
		controller.abort();
		page = undefined;
	}
	function close() {
		clear();
		dialog.close();
		if (!document.hidden) owner.focus({ preventScroll: true });
		onclose();
	}
	function current() {
		return !controller.signal.aborted && dialog.open && !document.hidden && navigator.onLine &&
			features.get().confluence && sameSession(account);
	}

	async function read() {
		if (!account?.oauth || !account.sessionId || !current()) return close();
		try {
			const res = await fetch('/api/confluence', {
				method: 'POST', cache: 'no-store', redirect: 'error', signal: controller.signal,
				headers: { 'Content-Type': 'application/json', 'X-Jiro-Session': account.sessionId },
				body: JSON.stringify({ id })
			});
			if (!current()) return;
			if (res.status === 401) void revalidate(true);
			if (!res.ok) throw new Error();
			const data: ConfluencePreview = await res.json();
			if (data?.id !== id || !data.title || typeof data.title !== 'string' || typeof data.excerpt !== 'string') throw new Error();
			if (current()) page = data;
		} catch {
			if (current()) failed = true;
		}
	}

	onMount(() => {
		dialog.showModal();
		const check = () => { if (!current()) close(); };
		const stopSession = me.listen(check);
		const stopFeatures = features.listen(check);
		void read();
		return () => {
			stopSession();
			stopFeatures();
			clear();
		};
	});
</script>

<svelte:document onvisibilitychange={() => { if (document.hidden) close(); }} />
<svelte:window onpagehide={close} onoffline={close} />

<dialog bind:this={dialog} aria-label="Confluence preview" oncancel={event => { event.preventDefault(); close(); }}
	class="m-auto w-130 max-w-[calc(100vw-var(--safe-area-left)-var(--action-inset-right)-2rem)] flex-col overflow-hidden rounded-xl border bg-surface text-text shadow-2xl backdrop:bg-black/30 open:flex">
	<header class="flex shrink-0 items-center gap-2 border-b py-1 pr-1 pl-4 text-small text-text-muted">
		<BookOpen class="size-icon-sm" />Confluence
		<button class="ml-auto grid size-control place-items-center rounded-md hover:bg-hover hover:text-text pointer-coarse:size-11"
			aria-label="Close preview" onclick={close}><X class="size-icon" /></button>
	</header>
	<div class="min-h-0 overflow-y-auto overscroll-contain p-4 wrap-anywhere" aria-live="polite">
		{#if page}
			<h2 class="mb-2 text-title font-semibold">{page.title}</h2>
			<p class="whitespace-pre-wrap">{page.excerpt || 'No text to preview.'}</p>
		{:else if failed}
			<p role="alert" class="text-text-muted">This Confluence page is unavailable.</p>
		{:else}
			<p role="status" class="text-text-muted">Loading page…</p>
		{/if}
	</div>
</dialog>

<style>
	dialog {
		inset: var(--action-inset-top) var(--action-inset-right) var(--safe-area-bottom) var(--safe-area-left);
		max-height: calc(100dvh - var(--action-inset-top) - var(--safe-area-bottom) - 2rem);
	}
</style>
