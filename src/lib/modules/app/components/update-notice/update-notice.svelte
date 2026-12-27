<script lang="ts">
	import { onMount } from 'svelte';
	import { updated } from '$app/state';
	import { activateUpdate, renewSignIn } from '#lib/modules/app/model/index.ts';
	import { draftsFor, queue, requestFiles } from '#lib/modules/issue/model/index.ts';
	import { features, me } from '#lib/modules/session/model/index.ts';
	import { drafts } from '#lib/modules/views/model/index.ts';
	import { updateLocks } from '#lib/shared/helpers/update-lock.ts';

	const unsent = $derived(Object.keys($requestFiles));
	let online = $state(true);
	let later = $state(false);
	let loading = $state(false);
	let message = $state('');
	let reminder: number;
	const edited = new WeakSet<Element>();
	let edits = 0;
	const renew = $derived(!updated.current && $me?.oauth && $features.renew);

	async function signIn() {
		if (loading || blocked()) return;
		if (hasDraft() && !window.confirm('Continue to Atlassian? Unsubmitted changes may be lost.')) return;
		const before = edits;
		loading = true;
		message = '';
		try { await renewSignIn(() => before === edits && !blocked()); }
		catch (error) {
			message = error instanceof Error ? error.message : 'Could not start sign-in.';
			loading = false;
		}
	}

	function input(event: Event) {
		if (event.target instanceof Element) edited.add(event.target);
		edits++;
	}

	function check() {
		online = navigator.onLine;
		if (online) void updated.check();
	}

	onMount(() => {
		// SvelteKit also polls and checks when a tab regains focus or becomes visible.
		check();
		const mounted = new AbortController();
		void navigator.serviceWorker?.ready.then((registration) => {
			if (mounted.signal.aborted) return;
			registration.addEventListener('updatefound', check, { signal: mounted.signal });
			if (registration.waiting || registration.installing) check();
		});
		document.addEventListener('input', input, true);
		return () => {
			mounted.abort();
			document.removeEventListener('input', input, true);
			window.clearTimeout(reminder);
		};
	});

	function postpone() {
		later = true;
		message = '';
		reminder = window.setTimeout(() => (later = false), 15 * 60_000);
	}

	function hasDraft() {
		const account = me.get();
		if (Object.keys(drafts.get()).length) return true;
		if (Object.values(draftsFor(account?.site, account?.user.id)?.get() ?? {}).some(Boolean)) return true;
		// Includes Tiptap, unsaved fields outside forms and restored comment composers.
		return Array.from(document.querySelectorAll('input, textarea, [contenteditable="true"]')).some((field) =>
			edited.has(field) || (field.closest('form') && field.textContent?.trim())
		);
	}

	function blocked() {
		return !navigator.onLine || document.hidden || Object.keys(requestFiles.get()).length > 0 || updateLocks.get() > 0 || queue.get().length > 0 ||
			document.querySelector('dialog[open], [role="dialog"]:not(dialog), [aria-busy="true"]');
	}

	async function reload() {
		if (loading) return;
		if (blocked()) {
			message = 'Finish your work before reloading.';
			return;
		}
		if (hasDraft() && !window.confirm('Reload Jiro? Unsubmitted changes may be lost.')) return;
		const before = edits;
		loading = true;
		message = '';
		try {
			const registration = await navigator.serviceWorker?.getRegistration().catch(() => undefined);
			await activateUpdate(registration);
			// A save, a new edit or a backgrounded window during installation cancels this attempt.
			if (blocked() || edits !== before) {
				message = 'Reload paused. Try again when ready.';
				return;
			}
			location.reload();
		} catch {
			message = 'Could not load the update. Try again.';
		} finally {
			loading = false;
		}
	}
</script>

<svelte:window ononline={check} onoffline={check} onpageshow={check} />

{#if (updated.current || renew) && online && !later}
	<div
		class="fixed right-[calc(var(--safe-area-right)+0.75rem)] z-40 flex max-w-[calc(100vw-1.5rem-var(--safe-area-left)-var(--safe-area-right))] flex-wrap items-center gap-1 rounded-xl border bg-card p-1.5 pl-3 text-control text-text shadow-xl max-md:top-[calc(var(--safe-area-top)+0.75rem)] md:bottom-[calc(var(--page-bottom)+1rem)]"
	>
		<div role="status" class="mr-auto pr-2">
			<span class="font-medium">{renew ? 'Workspace permissions changed' : 'Update available'}</span>
			{#if unsent.length}
				<p class="text-small text-text-muted">Unsent files on {unsent[0]}</p>
			{:else if $updateLocks || $queue.length}
				<p class="text-small text-text-muted">Waiting for pending changes</p>
			{:else if message}
				<p class="max-w-72 text-small text-text-muted">{message}</p>
			{:else if renew}
				<p class="text-small text-text-muted">Sign in again for the new features.</p>
			{/if}
		</div>
		<button type="button" class="h-control rounded-lg px-2 text-text-muted hover:bg-hover pointer-coarse:min-h-11" disabled={loading} onclick={postpone}>Later</button>
		<button
			type="button"
			class="h-control rounded-lg bg-accent px-3 text-on-accent disabled:opacity-50 pointer-coarse:min-h-11"
			disabled={loading || unsent.length > 0 || $updateLocks > 0 || $queue.length > 0}
			onclick={renew ? signIn : reload}
		>{renew ? (loading ? 'Signing in…' : 'Sign in with Atlassian') : (loading ? 'Updating…' : 'Reload')}</button>
	</div>
{/if}
