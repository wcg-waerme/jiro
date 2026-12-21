<script lang="ts">
	import { onMount } from 'svelte';
	import favicon from '#lib/assets/favicon.svg';
	import type { Kind, Me } from '#lib/shared/jira/api.ts';
	import { lastSite, signIn } from '#lib/modules/app/model/index.ts';

	// one more site: the one shown is still there to go back to
	const adding = !!lastSite.get();

	let kind = $state<Kind>('cloud');
	let site = $state('');
	let email = $state('');
	let token = $state('');
	let error = $state('');
	let busy = $state(false);
	let cloud = $state('');
	let showToken = $state(false);

	onMount(() => {
		const result = new URL(location.href).searchParams.get('oauth');
		if (result === 'finish') void atlassian(true);
		if (result === 'error') error = 'Atlassian sign-in was cancelled or the site is unavailable. Try again.';
		void fetch('/api/oauth').then((r) => r.ok ? r.json() : null).then((c) => {
			if (site || email || token || kind === 'server') showToken = true;
			cloud = c?.site ?? '';
		}).catch(() => {});
	});

	async function atlassian(finish = false) {
		busy = true;
		error = '';
		try {
			const response = await fetch(finish ? '/api/oauth/finish' : '/api/oauth', { method: 'POST' });
			if (!response.ok) throw new Error();
			const data = await response.json();
			if (finish) await signIn(data as Me);
			else location.assign(data.url);
		} catch {
			error = 'Could not sign in with Atlassian. Please try again.';
			busy = false;
		}
	}

	async function submit(e: SubmitEvent) {
		e.preventDefault();
		if (busy) return;
		busy = true;
		error = '';
		try {
			const res = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind, site, email, token }) });
			const data: any = await res.json();
			if (!res.ok) throw new Error(data.error);
			// replaces the page: Back from the app mustn't land on it
			await signIn(data as Me);
		} catch (e) {
			error = (e as Error).message;
		} finally {
			busy = false;
		}
	}

	const field = 'h-9 rounded-md border bg-card px-3 text-text placeholder:text-text-faint';
</script>

<div class="grid h-full overflow-auto bg-sidebar p-4" style="padding-top: max(1rem, var(--action-inset-top)); padding-bottom: max(1rem, var(--safe-area-bottom))">
	<form class="m-auto flex w-full max-w-sm flex-col gap-3 rounded-xl border bg-surface p-6 shadow-sm" onsubmit={submit}>
		<div class="mb-2 flex items-center gap-2">
			<img class="size-6" src={favicon} alt="" />
			<h1 class="text-[0.9375rem] font-medium">{adding ? 'Add a Jira site' : 'Sign in to Jira'}</h1>
			{#if adding}<a class="ml-auto text-small text-text-muted hover:text-text" href="/">Cancel</a>{/if}
		</div>

		{#if cloud}
			<button type="button" disabled={busy} class="min-h-11 rounded-md bg-accent px-3 text-on-accent disabled:opacity-60" onclick={() => atlassian()}>Continue with Atlassian</button>
			<p class="text-center text-small break-all text-text-muted">{cloud.slice(8)}</p>
			<button type="button" class="min-h-10 border-t pt-2 text-small text-text-muted hover:text-text" aria-expanded={showToken} disabled={busy} onclick={() => showToken = !showToken}>{showToken ? 'Hide token options' : 'Use a token instead'}</button>
		{/if}

		{#if error}<p role="alert" class="text-small text-danger">{error}</p>{/if}
		{#if !cloud || showToken}
			<div class="flex gap-0.5 rounded-md border p-0.5">
				{#each [['cloud', 'Cloud'], ['server', 'Server / Data Center']] as [k, label] (k)}
					<button type="button" class="h-control flex-1 rounded text-control {kind === k ? 'bg-selected text-text' : 'text-text-muted hover:text-text'}" aria-pressed={kind === k} onclick={() => (kind = k as Kind)}>{label}</button>
				{/each}
			</div>

			<input class={field} type="url" placeholder={kind === 'cloud' ? 'https://acme.atlassian.net' : 'https://jira.acme.com'} bind:value={site} required autocomplete="url" />
			{#if kind === 'cloud'}
				<input class={field} type="email" placeholder="Email" bind:value={email} required autocomplete="username" />
			{/if}
			<input class={field} type="password" placeholder={kind === 'cloud' ? 'API token' : 'Personal access token'} bind:value={token} required autocomplete="current-password" />
			<p class="text-small text-text-faint">
				{#if kind === 'cloud'}
					Create one at <a class="text-link hover:underline" href="https://id.atlassian.com/manage-profile/security/api-tokens" target="_blank" rel="noreferrer">id.atlassian.com</a>.
				{:else}
					Jira › Profile › Personal Access Tokens.
				{/if}
				The token stays in an httpOnly cookie in this browser. Jiro forwards it to Jira with each request.
			</p>

			<button class="h-9 rounded-md bg-accent text-on-accent hover:opacity-90 disabled:opacity-60" disabled={busy}>{busy ? 'Checking…' : 'Sign in'}</button>
		{/if}
	</form>
</div>
