<script lang="ts">
	import { untrack, type Snippet } from 'svelte';
	import { openPlanning } from '#lib/modules/views/components/planning/navigation.ts';
	import Target from '@lucide/svelte/icons/target';
	import Box from '@lucide/svelte/icons/box';
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import type { Issue, Ref } from '#lib/shared/jira/api.ts';
	import { planningOf } from '#lib/shared/jira/planning.ts';
	import { linkedWork, type WorkPage } from '#lib/modules/issue/model/index.ts';
	import { me } from '#lib/modules/session/model/index.ts';

	let { issue, row }: { issue: Issue; row: Snippet<[Ref]> } = $props();
	const links = $derived($me?.kind === 'cloud' ? planningOf(issue) : []);
	let selected = $state('');
	const active = $derived(links.find(link => selected === link.id));
	const scope = $derived(active && $me ? JSON.stringify([$me.site, $me.user.id, $me.sessionId, issue.key, active.field, active.id]) : '');
	let project = $state('');
	let page = $state.raw<WorkPage>({ rows: [] });
	let reader: ReturnType<typeof linkedWork> | undefined;
	let previous = '';
	let retry = $state(0);

	// A shared project means the issues also have that project field, not
	// that the project belongs to this goal in Atlassian Home.
	const projects = $derived([...new Map(page.rows.flatMap(item => item.projects).map(link => [link.id, link])).values()]);
	const visible = $derived(page.rows.filter(item => !project || item.projects.some(link => project === link.id)));

	$effect(() => {
		void retry;
		const depth = scope === previous ? reader?.pages : undefined;
		if (!scope || scope !== previous) project = '';
		previous = scope;
		page = { rows: [] };
		if (!active) return;
		// Comments and transitions replace the issue object without changing
		// the selected link. Only a new field response should repeat the search.
		const view = linkedWork(untrack(() => issue), active, next => {
			page = next;
			if (!next.loading && project && !projects.some(item => item.id === project)) project = '';
		}, depth);
		reader = view;
		return view.stop;
	});
	function close() {
		selected = '';
	}
</script>

<svelte:document onvisibilitychange={() => { if (document.hidden) close(); }} />
<svelte:window onoffline={close} onpagehide={close} />

{#if links.length}
	<div class="flex flex-wrap gap-1.5" role="group" aria-label="Goals and projects">
		{#each links as link (link.id)}
			<button class="flex min-h-control min-w-0 max-w-full items-center gap-1.5 rounded-md border px-2 text-small hover:bg-hover pointer-coarse:min-h-11 {active === link ? 'bg-selected text-text' : 'text-text-muted'}"
				aria-expanded={active === link} title={link.label}
				onclick={() => selected = active === link ? '' : link.id}>
				{#if link.kind === 'goal'}<Target class="size-icon-sm shrink-0" />Goal{:else}<Box class="size-icon-sm shrink-0" />Project{/if}
				<span class="truncate text-text">{link.label}</span>
				<ChevronDown class="size-icon-sm shrink-0 {active === link ? 'rotate-180' : ''}" />
			</button>
		{/each}
	</div>
	{#if active}
		<section class="min-w-0 rounded-lg border p-1" aria-label="Linked work" aria-busy={!!page.loading}>
			<div class="flex flex-wrap items-center gap-1.5 px-2 py-1 text-small text-text-muted">
				<button class="min-h-control rounded-md px-1 text-link hover:bg-hover pointer-coarse:min-h-11" onclick={() => active && openPlanning(active)}>Open {active.kind}</button>
				<h2 class="font-medium">Other issues</h2>
				{#if page.rows.length}<span class="tabular-nums">{visible.length}{page.more ? '+' : ''}</span>{/if}
				{#if projects.length}
					<select class="ml-auto min-h-control max-w-full truncate rounded-md border bg-card px-1 text-text pointer-coarse:min-h-11" aria-label="Also linked to project" bind:value={project}>
						<option value="">All projects</option>
						{#each projects as item (item.id)}<option value={item.id}>{item.label}</option>{/each}
					</select>
				{/if}
			</div>
			<div class="max-h-64 overflow-y-auto">
				{#each visible as item (item.issue.key)}
					{@render row(item.issue)}
				{/each}
			</div>
			<div class="flex flex-wrap items-center gap-1 px-2 text-small text-text-muted" role="status">
				{#if page.unavailable}
					Linked work is unavailable.
					<button class="min-h-control rounded-md px-2 text-link hover:bg-hover pointer-coarse:min-h-11" onclick={() => retry++}>Retry</button>
				{:else if page.loading}
					Loading issues…
				{:else}
					{#if !visible.length}{page.more ? 'No matches on these pages.' : 'No other visible issues.'}{/if}
					{#if page.more}
						<button class="min-h-control rounded-md px-2 text-link hover:bg-hover pointer-coarse:min-h-11" onclick={() => reader?.more()}>Load more</button>
					{/if}
				{/if}
			</div>
		</section>
	{/if}
{/if}
