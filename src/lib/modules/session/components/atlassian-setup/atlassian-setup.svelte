<script lang="ts">
	import { tick } from 'svelte';
	import Help from '@lucide/svelte/icons/circle-question-mark';
	import Copy from '@lucide/svelte/icons/copy';
	import Check from '@lucide/svelte/icons/check';
	import X from '@lucide/svelte/icons/x';
	import { ASSETS_SCOPES, CALLBACK, CLOUD_SITE, CONFLUENCE_SCOPES, PERMISSIONS, PLANNING_SCOPES, PLANNING_WRITE_SCOPES } from '#lib/shared/jira/oauth.ts';
	import { signInOptions } from '#lib/modules/app/model/index.ts';

	let { site, onready }: { site?: string | null; onready: () => void } = $props();

	const steps = ['Choose the Jira site', 'Register the integration', 'Add permissions', 'Configure the server', 'Check sign-in'];
	const origin = 'https://' + location.host;
	const callback = origin + CALLBACK;
	const appName = 'Jiro · ' + location.host;
	const consoleUrl = 'https://developer.atlassian.com/console/myapps/';
	const guide = 'https://developer.atlassian.com/cloud/jira/platform/oauth-2-3lo-apps/';
	const action = 'min-h-11 rounded-md px-3 text-control hover:bg-hover';
	let dialog: HTMLDialogElement;
	let title = $state<HTMLHeadingElement>();
	let opener: HTMLButtonElement;
	let body = $state<HTMLDivElement>();
	let visible = $state(false);
	let step = $state(0);
	let address = $state('');
	let copied = $state('');
	let message = $state('');
	let checking = $state(false);
	let ready = $state(false);
	const cloud = $derived(address.trim().toLowerCase().replace(/\/$/, ''));
	const valid = $derived(CLOUD_SITE.test(cloud));
	const environment = $derived([
		'ORIGIN=' + origin,
		'JIRO_HOSTS=' + cloud.slice(8),
		'JIRO_OAUTH_SITE=' + cloud,
		'JIRO_OAUTH_CLIENT_ID=<client-id>',
		'JIRO_OAUTH_CLIENT_SECRET=<client-secret>',
		'JIRO_SECRET=<keep-existing-stable-secret>',
		'JIRO_DATA_PATH=<private-absolute-host-path>'
	].join('\n'));

	async function move(next: number) {
		step = next;
		message = copied = '';
		ready = false;
		await tick();
		if (body) body.scrollTop = 0;
		title?.focus({ preventScroll: true });
	}

	async function copy(label: string, value: string) {
		message = copied = '';
		try {
			await navigator.clipboard.writeText(value);
			copied = label;
		} catch {
			message = 'Select and copy the text manually.';
		}
	}

	async function check() {
		checking = true;
		message = '';
		try {
			const result = await signInOptions();
			ready = result.site === cloud && origin === location.origin;
			message = ready ? 'The server offers Atlassian sign-in for this site.' :
				'Check the HTTPS origin, Jira site and server configuration, then restart Jiro and try again.';
		} catch {
			message = 'Could not reach Jiro. Check the deployment and try again.';
		} finally {
			checking = false;
		}
	}
</script>

{#snippet value(label: string, text: string)}
	<div class="flex items-start gap-1 rounded-md border bg-sidebar p-2">
		<div class="min-w-0 flex-1">
			<div class="mb-1 font-medium">{label}</div>
			<code class="block text-small break-all whitespace-pre-wrap select-text">{text}</code>
		</div>
		<button type="button" class="grid size-control shrink-0 place-items-center rounded-md hover:bg-hover pointer-coarse:size-11" aria-label="Copy {label}" onclick={() => copy(label, text)}>
			{#if copied === label}<Check class="size-icon" />{:else}<Copy class="size-icon" />{/if}
		</button>
	</div>
{/snippet}

<button type="button" bind:this={opener} class="grid size-11 shrink-0 place-items-center rounded-lg text-text-muted hover:bg-hover hover:text-text"
	aria-label="Set up Atlassian sign-in" title="Set up Atlassian sign-in" aria-haspopup="dialog"
	onclick={async () => { address = site ?? ''; visible = true; await tick(); dialog.showModal(); void move(0); }}>
	<Help class="size-5" />
</button>

<dialog bind:this={dialog} aria-label="Set up Atlassian sign-in" onclose={() => { visible = false; opener.focus({ preventScroll: true }); }}
	class="m-auto w-[min(31rem,94vw)] max-w-none rounded-xl border bg-card text-text shadow-xl backdrop:bg-black/50">
	{#if visible}
	<div class="flex max-h-[calc(100dvh-var(--safe-area-top)-var(--safe-area-bottom)-3rem)] flex-col text-small">
		<header class="flex shrink-0 items-center gap-2 border-b px-4 py-2">
			<div class="flex-1">
				<p class="text-text-muted">Admin setup · Step {step + 1} of {steps.length}</p>
				<h2 bind:this={title} tabindex="-1" class="text-ui font-semibold outline-none">{steps[step]}</h2>
			</div>
			<button type="button" class="grid size-11 place-items-center rounded-lg hover:bg-hover" aria-label="Close setup" onclick={() => dialog.close()}><X class="size-icon" /></button>
		</header>
		<div bind:this={body} class="min-h-0 space-y-3 overflow-y-auto overscroll-contain p-4">
			{#if step === 0}
				<p>One administrator sets up this internal Jiro installation once. Everyone else uses <strong>Continue with Atlassian</strong> after setup.</p>
				<p class="text-text-muted">This guide only prepares public settings. Keep secrets in the protected server environment.</p>
				<label class="flex flex-col gap-1 font-medium">
					Jira Cloud address
					<input type="url" autocomplete="off" placeholder="https://example.atlassian.net" bind:value={address} onkeydown={(e) => { if (e.key === 'Enter' && valid) void move(1); }}
						class="min-h-11 min-w-0 rounded-md border bg-surface px-2 text-base font-normal" />
				</label>
				{#if address && !valid}<p role="alert">Use the HTTPS site address ending in .atlassian.net without a path.</p>{/if}
				<p class="text-text-muted">Open this guide at the public Jiro address. Use a separate app for each deployment, including a sandbox.</p>
				{#if origin !== location.origin}<p role="alert">This page uses HTTP. Open Jiro over HTTPS before registering the callback.</p>{/if}
			{:else if step === 1}
				<p>Open the <a href={consoleUrl} target="_blank" rel="noreferrer">Atlassian developer console</a> and choose <strong>Create → OAuth 2.0 integration</strong>.</p>
				{@render value('App name', appName)}
				<p>Under <strong>Authorization → OAuth 2.0 (3LO) → Configure</strong>, save this exact address.</p>
				{@render value('Callback URL', callback)}
				<a href={guide} target="_blank" rel="noreferrer">Atlassian’s setup guide</a>
			{:else if step === 2}
				<p>In <strong>Permissions</strong>, add each API, configure its scopes and save. These include personal settings, boards, service requests and changes to Space role membership.</p>
				{#each Object.entries(PERMISSIONS) as [label, scopes] (label)}
					{@render value(label, scopes.join('\n'))}
				{/each}
				<details>
					<summary class="cursor-pointer">Goals, Projects, Objects and Documents</summary>
					<p>Add the scopes for the features you want before enabling their settings on this server. One sign-in covers all enabled features. Existing users may need to sign in again.</p>
					{@render value('Goals and Projects · JIRO_PLANNING=1', PLANNING_SCOPES.join('\n'))}
					{@render value('Editing · also set JIRO_PLANNING_WRITE=1', PLANNING_WRITE_SCOPES.join('\n'))}
					{@render value('Objects (Jira Assets) · JIRO_ASSETS=1', ASSETS_SCOPES.join('\n'))}
					{@render value('Documents (Confluence) · JIRO_CONFLUENCE=1', CONFLUENCE_SCOPES.join('\n'))}
				</details>
				<p>Jiro adds <code>offline_access</code> to the consent request for rotating refresh tokens. Jira permissions still apply.</p>
			{:else if step === 3}
				<p>Get the client ID and secret from <strong>Settings</strong> in the <a href={consoleUrl} target="_blank" rel="noreferrer">developer console</a>. Replace placeholders only on the server.</p>
				{@render value('Environment template', environment)}
				<p>Keep the current cookie secret. On a new installation use a random secret of at least 32 characters. Keep any other approved Jira hosts you still need.</p>
				<p>Use a persistent private directory (UID 1000, mode 0700) and one app process. Apply <code>deploy/compose.oauth.yaml</code> after <code>compose.production.yaml</code>. Without Compose use <code>JIRO_DATA_DIR</code> for the container path. Restart Jiro.</p>
			{:else}
				<p>Check whether this Jiro offers Atlassian sign-in for <strong class="break-all">{cloud.slice(8)}</strong>.</p>
				<button type="button" class="{action} border" disabled={checking} onclick={check}>{checking ? 'Checking…' : 'Check configuration'}</button>
				<p>Sign in as the app owner first. Confirm the site and account after consent in the same browser profile. Test the installed web app separately.</p>
				<p>To allow colleagues, restrict who can reach Jiro and <a href="{guide}#distributing-your-oauth-2-0--3lo--apps" target="_blank" rel="noreferrer">enable sharing in Distribution</a>. Sharing alone does not restrict your audience.</p>
			{/if}
		</div>
		<footer class="flex shrink-0 flex-wrap items-center gap-1 border-t px-3 py-2">
			<div role="status" class="w-full text-text-muted empty:hidden">{message || (copied ? copied + ' copied' : '')}</div>
			{#if step}<button type="button" class={action} disabled={checking} onclick={() => move(step - 1)}>Back</button>{/if}
			<button type="button" class="ml-auto min-h-11 rounded-md bg-accent px-4 text-control text-on-accent disabled:opacity-50" disabled={checking || !valid}
				onclick={() => { if (step < steps.length - 1) void move(step + 1); else { dialog.close(); if (ready) onready(); } }}>
				{step < steps.length - 1 ? 'Next' : 'Done'}
			</button>
		</footer>
	</div>
	{/if}
</dialog>

<style>
	dialog a { color: var(--link); text-decoration: underline; }
</style>
