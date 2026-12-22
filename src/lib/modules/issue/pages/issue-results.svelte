<script lang="ts">
	import { day, type Box } from '#lib/shared/helpers/ui.ts';
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import { IssueBoard } from '#lib/modules/issue/components/issue-board/index.ts';
	import { SprintReport } from '#lib/modules/views/components/sprint-report/index.ts';
	import { IssueInsights } from '#lib/modules/issue/components/issue-insights/index.ts';
	import { IssueList } from '#lib/modules/issue/components/issue-list/index.ts';
	import { IssueTimeline } from '#lib/modules/issue/components/issue-timeline/index.ts';
	import { Picker } from '#lib/shared/components/picker/index.ts';
	import { type Group } from '#lib/modules/issue/model/grouping.ts';
	import { type Sprint } from '#lib/shared/jira/api.ts';
	import { moveToGroup, seen, unread, type Column } from '#lib/modules/issue/model/index.ts';
	import { completeSprint, createSprint, RELEASES, startSprint, more, rank, ranked, reviewerField, searchFor, insightJql, UNAVAILABLE_FILTER, withFilter } from '#lib/modules/views/model/index.ts';
	import { ReleaseList } from '#lib/modules/views/components/release-list/index.ts';
	import { error } from '#lib/modules/session/model/index.ts';
	import type { IssueView } from './issue-view.svelte.ts';
	import type { RowActions } from './row-actions.svelte.ts';
	import type { IssueNavigation } from './issue-navigation.svelte.ts';
	import type { RowSelection } from './row-selection.svelte.ts';

	let { data, edits, rows, navigation, oncreate, refresh, say, report }: {
		data: IssueView;
		edits: RowActions;
		rows: RowSelection;
		navigation: IssueNavigation;
		oncreate: (column?: Column) => void;
		refresh: () => Promise<unknown> | void;
		say: (text: string, ok: boolean) => void;
		report: (e: unknown) => void;
	} = $props();

	const { view, base, mode, results, busy, capped, chosen, facets, all, query, filterCount, firstLoad } = $derived(data);
	const { shown, counted, scrum, planning, active, boardSprints, sprintList, display, context, onBoard } = $derived(data);
	const { groups, grouping, show, collapsed, setMode, clearFilter } = $derived(data);
	const { highlighted, marked, mark } = $derived(rows);
	const { pickProp, pickRowStatus, folded } = $derived(edits);
	const { openIssue, go } = $derived(navigation);
	let list = $state<ReturnType<typeof IssueList>>();

	export function foldedGroups() {
		return list?.foldedGroups() ?? null;
	}

	/** Search for the issues behind an Insights number, the Filter folded in. */
	function searchInsight(clause: string, days: number) {
		searchFor(withFilter(insightJql(results, clause, days), chosen, facets, $reviewerField), {}, false);
		go('search', null);
	}

	const sprinting = $derived(data.sprintWrite.pending);
	let completing = $state<{ anchor: Box; owner: Element; sprint: Sprint; open: string[] } | null>(null);
	function sprintDo(what: () => Promise<void>, done: string) {
		return data.sprintWrite.run(async () => {
			try {
				await what();
				say(done, true);
			} catch (e) {
				report(e);
			}
			await refresh();
		}).catch(report);
	}
	function complete(el: Element, g: Group) {
		// Folding a branch only affects navigation. The confirmation still counts every matching sprint issue.
		const open = shown.filter((i) => i.sprint?.id === g.sprint!.id && i.status.cat !== 'done').map((i) => i.key);
		if (open.length) completing = { anchor: el.getBoundingClientRect(), owner: el, sprint: g.sprint!, open };
		else finish(g.sprint!, [], null);
	}
	function finish(s: Sprint, open: string[], to: Sprint | null) {
		const move = open.length ? ` Move ${open.length} open ${open.length === 1 ? 'issue' : 'issues'} to ${to?.name ?? 'the backlog'}?` : '';
		if (confirm(`Complete ${s.name} for the whole team?${move}`)) sprintDo(() => completeSprint(scrum!, s, open, to), `${s.name} completed`);
	}
	function start(s: Sprint) {
		const duration = s.end && Date.parse(s.end) > Date.now() ? `until ${day(s.end)}` : 'for 14 days';
		if (confirm(`Start ${s.name} now ${duration} for the whole team?`)) sprintDo(() => startSprint(scrum!, s), `${s.name} started`);
	}

	$effect(() => {
		void data.selectionScope;
		completing = null;
	});
</script>

{#snippet skeletonRows()}
	<div class="flex flex-1 flex-col px-1.5 pt-1.5" aria-label="Loading">
		<div class="flex animate-pulse flex-col">
			<div class="h-9 rounded-md bg-hover"></div>
			{#each { length: 8 }, n (n)}
				<div class="flex h-11 items-center gap-3 px-4">
					<span class="size-3.5 rounded-full bg-hover"></span>
					<span class="h-3 w-16 rounded bg-hover"></span>
					<span class="h-3 rounded bg-hover" style:width="{[48, 36, 56, 30][n % 4]}%"></span>
					<span class="ml-auto size-5 rounded-full bg-hover"></span>
				</div>
			{/each}
		</div>
	</div>
{/snippet}

<!-- a sprint's dates, and what its heading can do: the one to come starts, the active one completes; the backlog makes the next -->
{#snippet sprintActions(g: Group)}
	{@const act = 'h-chip pointer-coarse:min-h-11 shrink-0 rounded-md px-2 text-small text-text-muted hover:bg-hover hover:text-text disabled:opacity-50'}
	{#if g.sprint?.start && g.sprint.end}<span class="mr-1.5 shrink-0 text-small text-text-faint max-md:hidden">{day(g.sprint.start)} – {day(g.sprint.end)}</span>{/if}
	{#if g.sprint?.state === 'future'}
		<button class={act} disabled={sprinting} onclick={() => start(g.sprint!)}>Start sprint</button>
	{:else if g.sprint?.state === 'active'}
		<button class={act} disabled={sprinting} onclick={(e) => complete(e.currentTarget, g)}>Complete sprint</button>
	{:else if g.id === 'backlog'}
		<button class={act} disabled={sprinting} onclick={() => sprintDo(() => createSprint(scrum!, view.name), 'Sprint created')}>Create sprint</button>
	{/if}
{/snippet}

{#snippet branch(ticket: string)}
	{@const shut = collapsed.has(ticket)}
	<button class="sticky left-0 z-[1] -mr-8 grid w-8 shrink-0 place-items-center rounded-md text-text-muted hover:text-text"
		aria-expanded={!shut} aria-label="Children of {ticket}" title={shut ? 'Show child issues' : 'Hide child issues'}
		onclick={() => shut ? collapsed.delete(ticket) : collapsed.add(ticket)}>
		<ChevronRight class="size-icon-sm transition-transform {shut ? '' : 'rotate-90'}" />
	</button>
{/snippet}

{#if view.id === RELEASES.id}
	<ReleaseList onpick={(id) => go(id, null)} />
{:else if base === UNAVAILABLE_FILTER}
	<p class="p-6 text-text-faint">This view is unavailable. Check your access in Jira or open another view.</p>
{:else if !view.jql && !view.board}
	<p class="p-6 text-text-faint">Search by text or issue key, add filters or enter JQL. Save a search as a view.</p>
{:else if firstLoad && !shown.length}
	{#if busy || !$error}{@render skeletonRows()}{:else}<p class="p-6 text-text-faint">{$error}</p>{/if}
{:else if scrum && mode === 'board' && (!planning || !active.size)}
	<div class="flex flex-col items-start gap-2 p-6 text-text-faint">
		<p>{!planning ? busy ? 'Loading sprint data…' : 'Sprint data unavailable. Open the list to see all issues.' : 'No active sprint.'}</p>
		<button class="h-control rounded-md border px-2 text-text-muted hover:bg-hover hover:text-text" onclick={() => setMode('list')}>Show list</button>
	</div>
{:else if !shown.length && !(scrum && mode === 'insights') && !(sprintList && !all.length && !query)}
	<div class="flex flex-col items-start gap-2 p-6 text-text-faint">
		<p>{query ? 'No matches' : all.length ? `None of the ${all.length} issues match the filter` : 'No issues'}</p>
		{#if filterCount && all.length}<button class="h-control rounded-md border px-2 text-text-muted hover:bg-hover hover:text-text" onclick={clearFilter}>Clear filter</button>
		{:else if !query && !all.length && view.id !== 'search'}<button class="h-control rounded-md border px-2 text-text-muted hover:bg-hover hover:text-text" onclick={() => oncreate()}>New issue</button>{/if}
	</div>
{:else if mode === 'insights'}
	<IssueInsights issues={counted} name={view.name} {show} {capped} onopen={openIssue} onsearch={searchInsight}>
		{#snippet head()}
			{#if scrum}{#key scrum}<SprintReport board={scrum} onopen={openIssue} />{/key}{/if}
		{/snippet}
	</IssueInsights>
{:else if mode === 'board'}
	<!-- a view of its own: the board renders its first cards anew, not the last view's count -->
	{#key view.id}<IssueBoard {context} issues={onBoard} {display} {show} unread={(i) => unread($seen, i)} config={view.board?.columns} selected={highlighted} onselect={openIssue} oncreate={oncreate} onerror={report} {marked} onmark={mark} onprop={pickProp} onrank={ranked(view.jql) ? (k, to) => rank(results, k, to, view.id).catch(report) : undefined} />{/key}
{:else if mode === 'timeline'}
	{#key view.id}<IssueTimeline {groups} {show} {marked} onmark={mark} unread={(i) => unread($seen, i)} selected={highlighted} onselect={openIssue} onstatus={pickRowStatus} onfold={folded} {branch} onprop={pickProp} />{/key}
{:else}
	{#key view.id}<IssueList bind:this={list} {groups} {show} unread={(i) => unread($seen, i)} selected={highlighted} onselect={openIssue} onstatus={pickRowStatus} onfold={folded} {branch} onmove={grouping === 'none' || (grouping === 'sprint' && !planning) ? undefined : (k, g) => moveToGroup(k, grouping, g).catch(report)} actions={sprintList ? sprintActions : undefined} {marked} onmark={mark} onprop={pickProp} more={capped} onend={() => more(results)} />{/key}
{/if}

{#if completing}
	{@const c = completing}
	<Picker
		anchor={c.anchor}
		owner={c.owner}
		options={[{ id: 'backlog', label: 'Backlog', value: null as Sprint | null }, ...boardSprints.filter((s) => s.state === 'future').map((s) => ({ id: String(s.id), label: s.name, value: s as Sprint | null }))]}
		placeholder="Move {c.open.length} open {c.open.length === 1 ? 'issue' : 'issues'} to…"
		onpick={(to: Sprint | null) => finish(c.sprint, c.open, to)}
		onclose={() => (completing = null)}
	/>
{/if}
