<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { watchStoredData } from '../model/resume.model.ts';
	import favicon from '#lib/assets/favicon.svg';
	import type { Kind, Me } from '#lib/shared/jira/api.ts';
	import { finishUpgrade, lastSite, signIn, signInOptions, type SignInOptions } from '#lib/modules/app/model/index.ts';
	import { AtlassianSetup } from '#lib/modules/session/components/atlassian-setup/index.ts';
	import { AtlassianUpgrade } from '#lib/modules/session/components/atlassian-upgrade/index.ts';
	import { PolicyLinks } from '#lib/modules/session/components/policy-links/index.ts';

	// one more site: the one shown is still there to go back to
	const adding = !!lastSite.get();

	let kind = $state<Kind>('cloud');
	let site = $state('');
	let email = $state('');
	let token = $state('');
	let error = $state('');
	let busy = $state(false);
	// Only an explicit null means this deployment uses tokens alone. Keep the
	// credential fields out of the DOM until we know the sign-in options.
	let options = $state<SignInOptions>();
	let cloud = $derived(options?.site);
	let checking = $state(true);
	let showToken = $state(false);
	let tokenForm = $derived(cloud === null || showToken);
	let firstField = $state<HTMLInputElement>();
	let primary = $state<HTMLButtonElement>();

	onMount(() => {
		const result = new URL(location.href).searchParams.get('oauth');
		if (result === 'planning') return void finishPlanning();
		if (result === 'finish') return void atlassian(true);
		if (result === 'upgrade') {
			busy = true;
			return void finishUpgrade(signIn).catch((e) => {
				error = (e as Error).message;
				busy = false;
				void loadOptions();
			});
		}
		if (result === 'error') error = 'Atlassian sign-in did not finish. Use the same site, account and browser profile. If the web app opened Safari, return to Jiro and try again.';
		void loadOptions();
		return watchStoredData();
	});

	async function loadOptions() {
		checking = true;
		try {
			options = await signInOptions();
		} catch {
			options = undefined;
		} finally {
			checking = false;
		}
	}

	function resetForm(next: Kind) {
		error = email = token = '';
		kind = next;
		site = next === 'cloud' ? cloud ?? '' : '';
	}

	async function switchMethod() {
		showToken = !showToken;
		resetForm('cloud');
		await tick();
		(showToken ? firstField : primary)?.focus();
	}

	async function finishPlanning() {
		busy = true;
		try {
			const response = await fetch('/api/oauth/finish', {
				method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ planning: true })
			});
			if (!response.ok) throw new Error();
			const { destination } = await response.json();
			location.replace(destination === 'projects' ? '/projects' : '/goals');
		} catch {
			busy = false;
			error = 'Could not connect Goals and Projects. Return to Jiro to keep using your existing Jira access.';
			void loadOptions();
		}
	}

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
			if (finish) void loadOptions();
		}
	}

	async function submit(e: SubmitEvent) {
		e.preventDefault();
		if (busy || !tokenForm) return;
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

	const field = 'min-h-control h-9 min-w-0 rounded-md border bg-card px-3 text-text placeholder:text-text-faint';
	const action = 'min-h-11 rounded-md bg-accent px-3 text-on-accent hover:opacity-90 disabled:opacity-60';
</script>

<div class="grid h-full overflow-auto bg-sidebar p-4" style="padding-top: max(1rem, var(--action-inset-top)); padding-bottom: max(1rem, var(--safe-area-bottom))">
	<div class="m-auto flex w-full max-w-sm min-w-0 flex-col gap-3 rounded-xl border bg-surface p-6 shadow-sm">
		<div class="flex items-center gap-2">
			<img class="size-6" src={favicon} alt="" />
			<h1 class="flex-1 text-ui font-medium">{options?.required ? 'Reconnect Jira' : adding ? 'Add a Jira site' : 'Sign in to Jira'}</h1>
			{#if adding}<a class="ml-auto text-small text-text-muted hover:text-text" href="/">Cancel</a>{/if}
			<AtlassianSetup site={cloud} onready={loadOptions} />
		</div>

		<form class="flex flex-col gap-3" onsubmit={submit}>
			{#if error}<p role="alert" class="text-small text-danger">{error}</p>{/if}
			{#if checking}
				<p role="status" class="text-small text-text-muted">{busy ? 'Signing in…' : 'Checking sign-in options…'}</p>
			{:else if tokenForm}
				<div class="flex gap-0.5 rounded-md border p-0.5">
					{#each [['cloud', 'Cloud'], ['server', 'Server / Data Center']] as [k, label] (k)}
						<button type="button" class="min-h-control flex-1 rounded text-control {kind === k ? 'bg-selected text-text' : 'text-text-muted hover:text-text'}" aria-pressed={kind === k} disabled={busy} onclick={() => { if (kind !== k) resetForm(k as Kind); }}>{label}</button>
					{/each}
				</div>

				<input class={field} type="url" aria-label="Jira site" placeholder={kind === 'cloud' ? 'https://acme.atlassian.net' : 'https://jira.acme.com'} bind:this={firstField} bind:value={site} required autocomplete="url" />
				{#if kind === 'cloud'}
					<input class={field} type="email" aria-label="Email" placeholder="Email" bind:value={email} required autocomplete="username" />
				{/if}
				<input class={field} type="password" aria-label={kind === 'cloud' ? 'API token' : 'Personal access token'} placeholder={kind === 'cloud' ? 'API token' : 'Personal access token'} bind:value={token} required autocomplete="current-password" />
				<p class="text-small text-text-faint">
					{#if kind === 'cloud'}
						Create one at <a class="text-link hover:underline" href="https://id.atlassian.com/manage-profile/security/api-tokens" target="_blank" rel="noreferrer">id.atlassian.com</a>.
					{:else}
						Jira › Profile › Personal Access Tokens.
					{/if}
					The token stays in an httpOnly cookie in this browser. Jiro forwards it to Jira with each request.
				</p>

				<button class={action} disabled={busy}>{busy ? 'Checking…' : 'Sign in'}</button>
			{:else if cloud}
				<p class="text-small break-all text-text-muted">{cloud.slice(8)}</p>
				{#if options?.upgrade}
					<AtlassianUpgrade {options} />
				{:else}
					<button bind:this={primary} type="button" disabled={busy} class={action} onclick={() => atlassian()}>Continue with Atlassian</button>
				{/if}
			{:else}
				<p role="alert" class="text-small text-danger">Could not load sign-in options.</p>
				<button bind:this={primary} type="button" class={action} onclick={loadOptions}>Try again</button>
			{/if}

			{#if !checking && cloud !== null}
				<button type="button" class="min-h-control self-center px-2 text-small text-text-muted hover:text-text hover:underline" disabled={busy} onclick={switchMethod}>
					{showToken ? 'Back to sign-in options' : options?.required ? 'Use a token for another account' : 'Sign in with an API token'}
				</button>
			{/if}
		</form>
		<PolicyLinks />
	</div>
</div>
