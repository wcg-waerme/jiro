<script lang="ts">
	import { onMount } from 'svelte';
	import { me } from '#lib/modules/session/model/index.ts';
	import { signInOptions, startUpgrade, type SignInOptions } from '#lib/modules/app/model/index.ts';

	let { options }: { options?: SignInOptions } = $props();
	let available = $state<SignInOptions>();
	const config = $derived(options ?? available);
	let error = $state('');
	let confirming = $state(false);
	let busy = $state(false);

	onMount(() => {
		if (!options && $me?.kind === 'cloud' && !$me.oauth)
			void signInOptions().then((result) => available = result).catch(() => error = 'Could not check Atlassian sign-in.');
	});

	async function start() {
		if (!config?.site || busy) return;
		error = '';
		busy = true;
		try {
			await startUpgrade(config, options ? undefined : $me ?? undefined);
		} catch (e) {
			error = (e as Error).message;
			busy = false;
		}
	}
</script>

{#if config?.site && (options || (config.site === $me?.site && $me?.kind === 'cloud' && !$me.oauth))}
	<div class="flex flex-col gap-2 text-small">
		{#if config.reconnect}
			<p>Jira could not verify the old token. If you already switched on another device, reconnect with the same Atlassian account. Otherwise sign in with a valid token first.</p>
		{:else if config.required}
			<p>This account already uses Atlassian sign-in. Connect this device with the same account to resume your work and sync any queued changes.</p>
		{:else if confirming}
			<p>Use the same account on <strong class="break-all">{config.site.slice(8)}</strong>. This switch is permanent across devices. Other devices will ask you to sign in again.</p>
			<p class="text-text-muted">Your preferences and saved drafts stay. Jiro replaces this browser’s token after verification. Revoke the old token in Atlassian once you no longer need it.</p>
		{:else}
			<p class="text-text-muted">Connect this account through Atlassian and keep your personal settings.</p>
		{/if}
		{#if confirming || config.required}
			<button type="button" class="min-h-11 rounded-md bg-accent px-3 text-control text-on-accent disabled:opacity-60" disabled={busy} onclick={start}>
				{busy ? 'Connecting…' : config.required ? 'Continue with Atlassian' : 'Confirm and continue with Atlassian'}
			</button>
			{#if !config.required}
				<button type="button" class="min-h-control rounded-md hover:bg-hover pointer-coarse:min-h-11" disabled={busy} onclick={() => { confirming = false; error = ''; }}>Cancel switch</button>
			{/if}
		{:else}
			<button type="button" class="min-h-11 rounded-md border px-3 text-control hover:bg-hover" onclick={() => confirming = true}>Switch to Atlassian sign-in</button>
		{/if}
	</div>
{/if}
{#if error}<p role="alert" class="text-small text-danger">{error}</p>{/if}
