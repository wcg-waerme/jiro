<script lang="ts">
	// Chart presentation adapted from freethinkel/jiro 9ef5af0.
	import { me } from '#lib/modules/session/model/session.model.ts';
	import { sprintReport, velocity, sprintSnapshot, reportSprints, type ReportIssue } from '#lib/modules/views/model/index.ts';

	let { board, onopen }: { board: number; onopen: (key: string) => void } = $props();
	let picked = $state<number | null>(null);
	let history = $state(false);
	let refresh = $state(0);
	type Snapshot = Promise<Awaited<ReturnType<typeof sprintSnapshot>> | null>;
	const login = $derived(JSON.stringify([$me?.site, $me?.user.id, $me?.sessionId]));
	const options = $derived.by(() => {
		login;
		refresh;
		return reportSprints(board);
	});
	const speeds = $derived(history ? velocity(board).catch(() => null) : null);

	const day = (at: number) => new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
	const num = (n: number) => String(+n.toFixed(1));
	const sum = (list: ReportIssue[], unit: string | null) => (unit ? num(list.reduce((n, i) => n + (i.estimate ?? 0), 0)) : `${list.length} ${list.length === 1 ? 'issue' : 'issues'}`);
</script>

{#snippet issues(title: string, list: ReportIssue[], unit: string | null)}
	<div class="flex min-w-0 flex-col">
		<h4 class="flex items-baseline gap-2 px-1 pb-1 text-small text-text-muted">{title}<span class="ml-auto text-text-faint tabular-nums">{sum(list, unit)}</span></h4>
		<div class="flex max-h-[calc(8*var(--h-row))] flex-col overflow-x-hidden overflow-y-auto">
			{#each list as i (i.key)}
				<button class="flex h-row pointer-coarse:min-h-11 w-full min-w-0 shrink-0 items-center gap-2 rounded-md px-1 text-left hover:bg-hover" data-report-issue={i.key} onclick={() => onopen(i.key)}>
					<span class="shrink-0 text-text-muted tabular-nums">{i.key}</span>
					<span class="min-w-0 flex-1 truncate">{i.summary}</span>
					{#if i.added}<span class="shrink-0 text-small text-warning" title="Added after the sprint started">added</span>{/if}
					<span class="shrink-0 truncate text-small text-text-faint max-xl:hidden">{i.status}</span>
					{#if unit}<span class="w-6 shrink-0 text-right text-small text-text-muted tabular-nums">{i.estimate === null ? '–' : num(i.estimate)}</span>{/if}
				</button>
			{:else}
				<p class="px-1 text-text-faint">None</p>
			{/each}
		</div>
	</div>
{/snippet}

<section class="flex min-w-0 flex-col gap-3 rounded-lg border bg-card p-3" aria-label="Sprint report">
	<div class="flex flex-wrap items-center gap-x-3 gap-y-2">
		<h3 class="font-medium">Sprint report</h3>
		<button class="ml-auto min-h-control rounded-md px-2 text-small text-text-muted hover:bg-hover pointer-coarse:min-h-11" onclick={() => { picked = null; history = false; refresh++; }}>Refresh</button>
	</div>
	{#await options}
		<p class="text-text-muted">Loading sprints…</p>
	{:then choices}
		{@const chosen = choices.find((s) => s.id === picked) ?? choices[0]}
		{#if chosen}
			<div class="flex flex-wrap items-center gap-2">
				<select class="min-h-control min-w-0 max-w-full rounded-md border bg-card px-2 pointer-coarse:min-h-11 max-md:text-base" aria-label="Sprint" value={chosen.id} onchange={(e) => (picked = +e.currentTarget.value)}>
					{#each choices as s (s.id)}<option value={s.id}>{s.name}{s.state === 'active' ? ' · active' : ''}</option>{/each}
				</select>
				<button class="min-h-control rounded-md border px-2 text-small hover:bg-hover pointer-coarse:min-h-11" aria-pressed={history} onclick={() => (history = !history)}>{history ? 'Current status' : 'Show history'}</button>
			</div>
			{#key [login, board, chosen.id, refresh].join(':')}
				{@const snapshot = sprintSnapshot(board, chosen.id).catch(() => null)}
				{@render summary(board, chosen.id, history, snapshot)}
			{/key}
		{:else}
			<p class="text-text-muted">No active or closed sprints visible on this board.</p>
		{/if}
	{:catch}
		<p class="text-text-muted">Couldn’t load the sprints for this board. Check board access and refresh.</p>
	{/await}
</section>

{#snippet summary(boardId: number, sprint: number, historical: boolean, snapshot: Snapshot)}
	{#if historical}
		{#await sprintReport(boardId, sprint)}
			<p class="text-text-muted">Loading history…</p>
		{:then r}
				{@const to = Math.max(r.end, r.done ?? Math.min(Date.now(), r.end), r.burn.at(-1)!.at)}
				{@const top = Math.max(1, ...r.burn.map((b) => b.left))}
				{@const x = (at: number) => ((at - r.start) / Math.max(1, to - r.start)) * 100}
				{@const y = (left: number) => 100 - (left / top) * 100}
				{@const until = r.done ?? Math.min(Date.now(), to)}
				<p class="text-small text-text-muted">
					{day(r.start)} – {day(r.end)}{r.done ? ` · completed ${day(r.done)}` : ''} · {r.unit ?? 'issues'} left{#if r.goal}<br /><span class="text-text">{r.goal}</span>{/if}
				</p>
				<div class="relative h-40 border-b border-l">
					<span class="absolute -top-0.5 left-1 z-[1] bg-card px-0.5 text-tiny text-text-faint tabular-nums">{num(top)}</span>
					<svg class="size-full overflow-visible" viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label="Burndown: {num(r.burn[0].left)} at the start, {num(r.burn.at(-1)!.left)} left">
						<!-- the guideline: from what was in at the start to nothing at the planned end -->
						<line x1="0" y1={y(r.burn[0].left)} x2={x(r.end)} y2="100" stroke="var(--text-faint)" stroke-dasharray="4 3" vector-effect="non-scaling-stroke" />
						<path d="M0 {y(r.burn[0].left)} {r.burn.map((b) => `H${x(b.at)} V${y(b.left)}`).join(' ')} H{x(until)}" fill="none" stroke="var(--danger)" stroke-width="2" vector-effect="non-scaling-stroke" />
					</svg>
				</div>
				<div class="-mt-2 flex justify-between text-tiny text-text-faint"><span>{day(r.start)}</span><span>{day(to)}</span></div>
				<div class="grid grid-cols-3 gap-4 max-lg:grid-cols-1">
					{@render issues('Completed', r.completed, r.unit)}
					{@render issues('Not completed', r.open, r.unit)}
					{@render issues('Removed from the sprint', r.removed, r.unit)}
				</div>
		{:catch}
			<p class="text-small text-text-muted" role="status">Jira didn’t provide sprint history for this account.</p>
			{@render current(snapshot)}
		{/await}
	{:else}
		{@render current(snapshot)}
	{/if}
{/snippet}

{#snippet current(snapshot: Snapshot)}
	<p class="text-small text-text-muted">Current status of visible issues on this board. This can change after the sprint ends.</p>
	{#await snapshot}
		<p class="text-text-muted">Loading issues…</p>
	{:then live}
		{#if live}
		<div class="grid grid-cols-2 gap-4 max-md:grid-cols-1">
			{@render issues('Done now', live.completed, null)}
			{@render issues('Open now', live.open, null)}
		</div>
		{:else}
			<p class="text-text-muted">Couldn’t load all sprint issues. Check access and refresh.</p>
		{/if}
	{/await}
{/snippet}

{#if speeds}
	{#await speeds then closed}
		{#if closed?.length}
			{@const last = closed.slice(-7)}
			{@const peak = Math.max(1, ...last.flatMap((v) => [v.committed, v.completed]))}
			{@const average = last.length ? last.reduce((n, v) => n + v.completed, 0) / last.length : 0}
			<section class="flex min-w-0 flex-col gap-3 rounded-lg border bg-card p-3" aria-label="Velocity">
				<div class="flex flex-wrap items-center justify-between gap-2">
					<h3 class="font-medium">Velocity <span class="font-normal text-text-faint">{num(average)} a sprint on average</span></h3>
					<span class="flex gap-3 text-small text-text-muted">
						<span class="flex items-center gap-1.5"><span class="size-2 rounded-sm bg-[var(--st-new)]"></span>Committed</span>
						<span class="flex items-center gap-1.5"><span class="size-2 rounded-sm bg-[var(--st-done)]"></span>Completed</span>
					</span>
				</div>
				<div class="relative flex h-32 items-end gap-2 border-b">
					<span class="absolute top-0 left-0 text-tiny text-text-faint tabular-nums">{num(peak)}</span>
					{#each last as v (v.id)}
						<div class="flex h-full flex-1 items-end justify-center gap-[2px] hover:bg-hover" data-tip="{v.name}: {num(v.committed)} committed, {num(v.completed)} completed">
							<span class="w-[min(1rem,35%)] rounded-t-sm bg-[var(--st-new)]" style:height="{(v.committed / peak) * 100}%"></span>
							<span class="w-[min(1rem,35%)] rounded-t-sm bg-[var(--st-done)]" style:height="{(v.completed / peak) * 100}%"></span>
						</div>
					{/each}
				</div>
				<div class="-mt-2 flex gap-2 text-tiny text-text-faint">
					{#each last as v (v.id)}<span class="min-w-0 flex-1 truncate text-center">{v.name}</span>{/each}
				</div>
			</section>
		{:else if closed === null}
			<p class="text-small text-text-muted">Velocity unavailable for this account.</p>
		{/if}
	{/await}
{/if}
