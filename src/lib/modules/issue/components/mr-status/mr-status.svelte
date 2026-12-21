<script lang="ts">
	import CircleCheck from '@lucide/svelte/icons/circle-check';
	import CircleX from '@lucide/svelte/icons/circle-x';
	import LoaderCircle from '@lucide/svelte/icons/loader-circle';
	import CircleDashed from '@lucide/svelte/icons/circle-dashed';
	import CircleSlash from '@lucide/svelte/icons/circle-slash';
	import GitMerge from '@lucide/svelte/icons/git-merge';
	import GitPullRequest from '@lucide/svelte/icons/git-pull-request';
	import GitPullRequestClosed from '@lucide/svelte/icons/git-pull-request-closed';
	import GitPullRequestDraft from '@lucide/svelte/icons/git-pull-request-draft';
	import { connectGitlab, loadMr, mrs } from '#lib/modules/issue/model/index.ts';
	import { ago, type Box } from '#lib/shared/helpers/ui.ts';

	/** `issue`: the key it is for. `compact`: a chip for a row, `!12` and the pipeline, with a card on hover, as Linear's
	 *  pull requests; asking GitLab is then the list's call. */
	let { url, issue, compact = false }: { url: string; issue?: string; compact?: boolean } = $props();

	$effect(() => {
		if (!compact) loadMr(url, issue);
	});

	const s = $derived($mrs[url]);
	const mr = $derived(s && 'state' in s ? s : null);

	// GitLab's pipeline statuses by what they mean here
	const RUNNING = ['running'];
	const WAITING = ['created', 'pending', 'preparing', 'waiting_for_resource', 'scheduled', 'waiting_for_callback'];

	const iid = $derived(url.match(/(\d+)$/)?.[1]);
	const STATE = { opened: 'Opened', merged: 'Merged', closed: 'Closed', locked: 'Locked' };

	// the card: after a moment under a still mouse, as a tooltip; a tap shows nothing (the row opens the issue)
	let card = $state<Box | null>(null);
	let timer: ReturnType<typeof setTimeout> | undefined;
	function enter(e: PointerEvent) {
		if (e.pointerType !== 'mouse') return;
		const el = e.currentTarget as Element;
		timer = setTimeout(() => (card = el.getBoundingClientRect()), 400);
	}
	const leave = () => (clearTimeout(timer), (card = null));
	// In the top layer to escape the scroller. Place it under the chip, or above near the bottom.
	let cardEl = $state<HTMLElement>();
	$effect(() => cardEl?.showPopover());
	const CARD = 160;
	const place = (b: Box) =>
		`right:${innerWidth - b.right}px;` + (b.bottom + CARD + 8 > innerHeight ? `bottom:${innerHeight - b.top + 6}px` : `top:${b.bottom + 6}px`);

	let connecting = $state(false);
	let token = $state('');
	let failure = $state('');
	// the server checks the token with GitLab first: a second or two
	let checking = $state(false);
	async function connect(e: SubmitEvent) {
		e.preventDefault();
		failure = '';
		checking = true;
		// the property's line, scrolled to the form: back to its start once the form is gone
		const line = (e.currentTarget as Element).closest('[data-value]');
		try {
			await connectGitlab(url, token);
			line?.scrollTo({ left: 0 });
			connecting = false;
			token = '';
		} catch (err) {
			failure = (err as Error).message;
		} finally {
			checking = false;
		}
	}
</script>

{#snippet pipeline(status: string)}
	{#if status === 'success'}<CircleCheck class="size-icon-sm text-success" />
	{:else if status === 'failed'}<CircleX class="size-icon-sm text-danger" />
	{:else if RUNNING.includes(status)}<LoaderCircle class="size-icon-sm animate-spin text-warning" />
	{:else if WAITING.includes(status)}<CircleDashed class="size-icon-sm text-warning" />
	{:else}<CircleSlash class="size-icon-sm text-text-faint" />{/if}
{/snippet}

{#snippet mrIcon(m: NonNullable<typeof mr>)}
	{#if m.state === 'merged'}<GitMerge class="size-icon-sm shrink-0 text-merged" />
	{:else if m.state === 'closed'}<GitPullRequestClosed class="size-icon-sm shrink-0 text-danger" />
	{:else if m.draft}<GitPullRequestDraft class="size-icon-sm shrink-0 text-text-faint" />
	{:else}<GitPullRequest class="size-icon-sm shrink-0 text-success" />{/if}
{/snippet}

{#if compact}
	{#if mr}
		<span class="flex h-5 items-center gap-1 overflow-hidden rounded-full border px-2 text-tiny {mr.pipeline ? 'min-w-12' : 'min-w-7.5'} text-text-muted tabular-nums" data-mr={mr.state} data-card onpointerenter={enter} onpointerleave={leave} role="img" aria-label="{STATE[mr.state]} merge request !{iid}{mr.pipeline ? `, pipeline ${mr.pipeline}` : ''}">
			{@render mrIcon(mr)}
			{#if mr.pipeline}<span class="grid shrink-0 place-items-center" data-pipeline={mr.pipeline}>{@render pipeline(mr.pipeline)}</span>{/if}
			<!-- clipped first when the row is narrow: the icons say the most -->
			<span class="min-w-0 overflow-hidden whitespace-nowrap">!{iid}</span>
		</span>
	{/if}
{:else if mr}
	<!-- the MR's icon and number, then its pipeline; the title and the rest in the card on hover -->
	<span class="inline-flex items-center gap-2">
		<a class="inline-flex items-center gap-1.5 text-text-muted tabular-nums hover:text-text hover:underline" href={url} target="_blank" rel="noreferrer" data-card onclick={(e) => e.stopPropagation()} onpointerenter={enter} onpointerleave={leave}>
			{@render mrIcon(mr)}!{iid}
		</a>
		{#if mr.pipeline}
			<a class="inline-flex items-center gap-1 text-small text-text-muted hover:text-text" href={mr.pipelineUrl} target="_blank" rel="noreferrer" title="Pipeline: {mr.pipeline}" data-pipeline={mr.pipeline} onclick={(e) => e.stopPropagation()}>
				{@render pipeline(mr.pipeline)}{mr.pipeline}
			</a>
			<!-- the job that failed: straight to its log -->
			{#if mr.job}<a class="text-small text-danger hover:underline" href={mr.job.url} target="_blank" rel="noreferrer" title="Failed job: {mr.job.name}" onclick={(e) => e.stopPropagation()}>{mr.job.name}</a>{/if}
		{/if}
	</span>
{:else if s && 'token' in s}
	{#if connecting}
		<!-- inside the field's edit button: its clicks and keys stay here -->
		<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
		<form class="flex flex-col gap-1.5 text-small" onsubmit={connect} onclick={(e) => e.stopPropagation()} onkeydown={(e) => e.stopPropagation()}>
			<span class="text-text-muted">
				A GitLab token with <code>read_api</code> shows its pipelines:
				<a class="text-link hover:underline" href="https://{s.token}/-/user_settings/personal_access_tokens?name=Jiro&scopes=read_api" target="_blank" rel="noreferrer">create one on {s.token}</a>.
			</span>
			<span class="flex gap-1.5">
				<input class="h-control min-w-0 flex-1 rounded-md border bg-card px-2" type="password" placeholder="GitLab token" aria-label="GitLab token" bind:value={token} required />
				<button class="h-control rounded-md border px-2 hover:bg-hover disabled:opacity-60" disabled={checking}>{checking ? 'Checking…' : 'Save'}</button>
			</span>
			{#if failure}<span class="text-danger">{failure}</span>{/if}
		</form>
	{:else}
		<button class="text-small text-text-faint hover:text-text hover:underline" onclick={(e) => (e.stopPropagation(), (connecting = true))}>Show pipeline: connect GitLab</button>
	{/if}
{:else if s && 'error' in s}
	<span class="text-small text-text-faint" title={s.error}>No pipeline: {s.error}</span>
{/if}

<!-- the card, for the row's chip and the property's link alike -->
{#if card && mr}
	<div bind:this={cardEl} popover="manual" style={place(card)} class="pointer-events-none fixed inset-auto m-0 flex w-80 max-w-[calc(100vw-1rem)] flex-col gap-1 rounded-lg border bg-card p-3 text-small text-text-muted shadow-lg" role="tooltip">
		<span class="flex items-start gap-2 text-ui text-text">
			<span class="grid h-5 place-items-center">{@render mrIcon(mr)}</span>
			<span class="line-clamp-2 font-medium">{mr.title}</span>
		</span>
		<span class="truncate pl-5.5">{mr.ref ?? `!${iid}`}</span>
		<span class="flex items-center gap-1.5 pl-5.5">
			{STATE[mr.state]}{mr.at ? ` ${ago(mr.at)}` : ''}{#if mr.files}<span>· {mr.files} {mr.files === '1' ? 'file' : 'files'}</span>{/if}
		</span>
		{#if mr.pipeline}
			<span class="flex min-w-0 items-center gap-1.5 pl-5.5">
				{@render pipeline(mr.pipeline)}Pipeline {mr.pipeline}{#if mr.job}<span class="truncate text-danger">in {mr.job.name}</span>{/if}
			</span>
		{/if}
	</div>
{/if}
