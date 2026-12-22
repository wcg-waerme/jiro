<script lang="ts">
	import type { Snippet } from 'svelte';
	import { Avatar } from '#lib/shared/components/avatar/index.ts';
	import { JiraIcon } from '#lib/shared/components/jira-icon/index.ts';
	import { StatusIcon } from '#lib/modules/issue/components/status-icon/index.ts';
	import Eye from '@lucide/svelte/icons/eye';
	import Info from '@lucide/svelte/icons/info';
	import EyeOff from '@lucide/svelte/icons/eye-off';
	import { color, kept } from '#lib/shared/helpers/ui.ts';
	import { CAT_LABEL, CATS, type Cat, type Issue } from '#lib/shared/jira/api.ts';
	import { atStake, breakdown, clauseOf, digest, money, onTime, valued, byCat, epics, issues as cached, leadTimes, overdue, stale, today, unassigned, weekly, within, type Split } from '#lib/modules/issue/model/index.ts';
	import { me } from '#lib/modules/session/model/index.ts';
	import Copy from '@lucide/svelte/icons/copy';

	// A view's issues as numbers and charts, counted from the cache: no request to Jira
	let {
		issues: every,
		name,
		show,
		capped = false,
		onopen,
		onsearch,
		head
	}: {
		/** The view's open issues, and its done ones of the last 90 days at least. */
		issues: Issue[];
		/** The view's name, for the summary copied for Slack. */
		name: string;
		/** The properties Display shows on a row, as the list's rows (merge requests aside). */
		show: string[];
		/** The view was cut at the sync's limit: the numbers are of its first issues only. */
		capped?: boolean;
		onopen: (key: string) => void;
		/** Search for the issues behind a number: the view's open ones matching `clause` and those done in the last `days`. */
		head?: Snippet;
		onsearch: (clause: string, days: number) => void;
	} = $props();

	// the period done issues are counted for: two weeks, a month, a quarter (the most done ones a view of open ones syncs)
	const PERIODS = [
		{ days: 14, label: '2 weeks' },
		{ days: 30, label: 'Month' },
		{ days: 90, label: 'Quarter' }
	];
	const period = kept('insights.period', 90);
	const issues = $derived(within(every, $period));
	const MIN_LEAD = 5;

	let copied = $state(false);
	async function copySummary() {
		const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
		const all = Object.values($cached);
		const text = digest(name, issues, all, $period, { b: (s) => `*${s}*`, issue: (i) => `${i.key} ${i.summary}` });
		const html = digest(esc(name), issues, all, $period, { b: (s) => `<b>${s}</b>`, issue: (i) => `<a href="${esc(`${$me?.site}/browse/${i.key}`)}">${i.key}</a> ${esc(i.summary)}` });
		// HTML keeps the links when pasted into Slack; plain text for anything else
		const blob = (s: string, type: string) => new Blob([s], { type });
		await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob(text.join('\n'), 'text/plain'), 'text/html': blob(html.join('<br>'), 'text/html') })]);
		copied = true;
		setTimeout(() => (copied = false), 2000);
	}

	const COLOR: Record<Cat, string> = { new: 'var(--st-new)', indeterminate: 'var(--st-progress)', done: 'var(--st-done)' };
	const STALE = 14;
	const STILL = 30;
	const has = (p: string) => show.includes(p);

	// cards folded to their title by the eye beside it, the same in every view
	const folded = kept<string[]>('insights', []);
	const open = (id: string) => !$folded.includes(id);
	const fold = (id: string) => folded.set(open(id) ? [...$folded, id] : $folded.filter((x) => x !== id));

	const cats = $derived(byCat(issues));
	const late = $derived(overdue(issues));
	const dueToday = $derived(late.filter((i) => i.due === today()).length);
	const idle = $derived(stale(issues, STALE));
	const nobody = $derived(unassigned(issues));
	// a trend: always the last 12 weeks, whatever the period
	const weeks = $derived(weekly(every));
	const peak = $derived(Math.max(1, ...weeks.flatMap((w) => [w.created, w.resolved])));
	const big = $derived(epics(issues, Object.values($cached)));
	const stake = $derived(atStake(issues));
	const worth = $derived(valued(issues));
	const dated = $derived(onTime(issues));
	const pct = (n: number) => `${Math.round(n * 100)}%`;
	const bd = (n: number) => `${+n.toFixed(1)} bd`;
	// a median of two or three issues says nothing: such rows are left out, and said so
	const leads = $derived(
		[
			{ title: 'Lead time by priority', all: leadTimes(issues, 'priority') },
			{ title: 'Lead time by type', all: leadTimes(issues, 'type') }
		].map((l) => ({ ...l, rows: l.all.filter((r) => r.n >= MIN_LEAD) }))
	);
	const splits = $derived([
		{ by: 'assignee' as const, title: 'By assignee', rows: breakdown(issues, 'assignee') },
		{ by: 'type' as const, title: 'By type', rows: breakdown(issues, 'type') },
		{ by: 'priority' as const, title: 'By priority', rows: breakdown(issues, 'priority') },
		// where the site has a Team field and the view's issues use it
		...(issues.some((i) => i.team) ? [{ by: 'team' as const, title: 'By team', rows: breakdown(issues, 'team') }] : [])
	]);

	const day = (d: Date | string) => new Date(d).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
	const ago = (d: string) => Math.floor((Date.now() - new Date(d).getTime()) / 86_400_000);
	const usd = (n: number) => `$${n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${+(n / 1e3).toFixed(1)}K` : n}`;
	const tip = (s: Split) => CATS.filter((c) => s.counts[c]).map((c) => `${s.counts[c]} ${CAT_LABEL[c].toLowerCase()}`).join(' · ');
</script>

<!-- beside a card's title: what the card counts, on hover -->
{#snippet info(text: string)}
	<span class="grid size-5 shrink-0 cursor-help place-items-center text-text-faint hover:text-text" data-tip={text} aria-label={text} role="img"><Info class="size-icon-sm" /></span>
{/snippet}

<!-- beside a card's title: shown on hover while the card is open, always once it is folded -->
{#snippet eye(id: string)}
	<button class="grid size-5 shrink-0 place-items-center rounded text-text-faint hover:bg-hover hover:text-text {open(id) ? 'opacity-0 group-hover/card:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100' : ''}" aria-label={open(id) ? 'Fold' : 'Unfold'} aria-pressed={!open(id)} title={open(id) ? 'Fold' : 'Unfold'} onclick={() => fold(id)}>
		{#if open(id)}<Eye class="size-icon-sm" />{:else}<EyeOff class="size-icon-sm" />{/if}
	</button>
{/snippet}

{#snippet tile(label: string, n: number, cat?: Cat, note?: string, onclick?: () => void)}
	<button class="flex flex-col items-start gap-1 rounded-lg border bg-card p-3 text-left enabled:hover:bg-hover" disabled={!onclick} {onclick}>
		<span class="flex items-center gap-1.5 text-small text-text-muted">
			{#if cat}<span class="size-2 rounded-full" style:background={COLOR[cat]}></span>{/if}{label}
		</span>
		<span class="text-2xl font-medium tabular-nums">{n}</span>
		{#if note}<span class="text-tiny text-text-faint">{note}</span>{/if}
	</button>
{/snippet}

<!-- a bar split by status category, as long as `of` makes it -->
{#snippet bar(counts: Record<Cat, number>, of: number, label: string)}
	<span class="flex h-2 min-w-0 flex-1 gap-[2px]" data-tip={label}>
		{#each CATS as c (c)}
			{#if counts[c]}<span class="h-full rounded-sm" style:width="{(counts[c] / of) * 100}%" style:background={COLOR[c]}></span>{/if}
		{/each}
	</span>
{/snippet}

{#snippet issueRow(i: Issue, when: (i: Issue) => string, tone?: (i: Issue) => string)}
			<button class="flex h-row w-full min-w-0 shrink-0 items-center gap-2 px-3 text-left hover:bg-hover" onclick={() => onopen(i.key)}>
				{#if has('priority')}<span class="grid w-4 shrink-0 place-items-center">{#if i.priority}<JiraIcon url={i.priorityIcon} title={i.priority} />{/if}</span>{/if}
				{#if has('key')}<span class="shrink-0 text-text-muted tabular-nums">{i.key}</span>{/if}
				<StatusIcon cat={i.status.cat} name={i.status.name} />
				{#if has('type')}<JiraIcon url={i.typeIcon} title={i.type} />{/if}
				<span class="min-w-0 flex-1 truncate">{i.summary}</span>
				{#if has('labels')}
					{#each i.labels.slice(0, 2) as l (l)}
						<span class="flex h-5 max-w-24 min-w-5.5 shrink items-center gap-1.5 overflow-hidden rounded-full border px-2 text-tiny text-text-muted" title={l}><span class="size-1.5 shrink-0 rounded-full" style:background={color(l)}></span><span class="min-w-0 overflow-hidden whitespace-nowrap">{l}</span></span>
					{/each}
				{/if}
				{#if has('status')}<span class="shrink-0 truncate text-small text-text-faint max-xl:hidden">{i.status.name}</span>{/if}
				{#if has('assignee')}<Avatar user={i.assignee} />{/if}
				<span class="shrink-0 text-small tabular-nums {tone?.(i) ?? 'text-text-faint'}">{when(i)}</span>
			</button>
{/snippet}

{#snippet issueRows(id: string, title: string, about: string, list: Issue[], when: (i: Issue) => string, tone?: (i: Issue) => string)}
	<section class="group/card flex min-w-0 flex-col rounded-lg border bg-card">
		<h3 class="flex items-center gap-1.5 px-3 pt-3 pb-2 font-medium">{title}{@render info(about)}{@render eye(id)}<span class="ml-auto text-text-faint tabular-nums">{list.length}</span></h3>
		{#if open(id)}
		<div class="flex max-h-[calc(8*var(--h-row))] flex-col overflow-x-hidden overflow-y-auto max-md:max-h-none max-md:overflow-visible">
			{#each list as i (i.key)}
				{@render issueRow(i, when, tone)}
			{:else}
				<p class="px-3 pb-3 text-text-faint">None</p>
			{/each}
		</div>
		{/if}
		<div class="h-1.5"></div>
	</section>
{/snippet}

<div class="min-h-0 flex-1 overflow-y-auto">
	<div class="mx-auto flex max-w-[60rem] flex-col gap-4 p-4 pb-[calc(1rem+var(--page-bottom)+var(--tab-bar))] md:p-6">
		{@render head?.()}
		<div class="flex flex-wrap items-center gap-x-3 gap-y-2">
			<p class="min-w-0 flex-1 basis-64 text-small text-text-faint">
				This view's {cats.new + cats.indeterminate} open issues and {cats.done + cats.dropped} done in the last {$period} days, as filtered, counted from the cache.
				{#if capped}<span class="text-warning">Jiro syncs a view's first issues only: the numbers leave out the rest. Narrow its JQL to see all.</span>{/if}
			</p>
			<div class="flex h-control shrink-0 items-center rounded-md border p-0.5 text-small" role="group" aria-label="Period">
				{#each PERIODS as p (p.days)}
					<button class="h-full rounded px-2 {$period === p.days ? 'bg-hover text-text' : 'text-text-muted hover:text-text'}" aria-pressed={$period === p.days} onclick={() => period.set(p.days)}>{p.label}</button>
				{/each}
			</div>
			<button class="flex h-control shrink-0 items-center gap-1.5 rounded-md border px-2 text-small text-text-muted hover:bg-hover hover:text-text" title="Copy a summary of the period, with links, to paste into Slack" onclick={() => copySummary().catch(() => {})}>
				<Copy class="size-icon-sm" />{copied ? 'Copied' : 'Copy for Slack'}
			</button>
		</div>

		<div class="grid grid-cols-6 gap-2 max-lg:grid-cols-3 max-md:grid-cols-2">
			{@render tile(CAT_LABEL.new, cats.new, 'new')}
			{@render tile(CAT_LABEL.indeterminate, cats.indeterminate, 'indeterminate')}
			{@render tile(`Done · ${$period} days`, cats.done, 'done', cats.dropped ? `+${cats.dropped} dropped` : undefined)}
			{@render tile('Unassigned', nobody.length, undefined, 'open, no one on it', nobody.length ? () => onsearch('assignee is EMPTY AND statusCategory != Done', $period) : undefined)}
			{@render tile('Due or overdue', late.length, undefined, dueToday ? `${dueToday} due today` : undefined)}
			{@render tile(`Untouched ${STALE}+ days`, idle.length)}
		</div>

		<section class="group/card flex flex-col gap-3 rounded-lg border bg-card p-3">
			<div class="flex flex-wrap items-center justify-between gap-2">
				<h3 class="flex items-center gap-1.5 font-medium">Created and resolved per week{@render info("How many of this view's issues were created, and how many resolved, each week of the last 12. Resolved: the resolution date, else when it went to Done; dropped ones (Not Needed, Won't Do) left out.")}{@render eye('weekly')}</h3>
				{#if open('weekly')}<span class="flex gap-3 text-small text-text-muted">
					<span class="flex items-center gap-1.5"><span class="size-2 rounded-sm bg-[var(--st-new)]"></span>Created</span>
					<span class="flex items-center gap-1.5"><span class="size-2 rounded-sm bg-[var(--st-done)]"></span>Resolved</span>
				</span>{/if}
			</div>
			{#if open('weekly')}
			<div class="relative flex h-40 items-end gap-1 border-b">
				<span class="absolute top-0 left-0 text-tiny text-text-faint tabular-nums">{peak}</span>
				<div class="absolute inset-x-0 top-0 border-t border-dashed"></div>
				{#each weeks as w (w.start.getTime())}
					<!-- the whole week's column is the hover target, not the thin bars -->
					<div class="flex h-full flex-1 items-end justify-center gap-[2px] hover:bg-hover" data-tip="Week of {day(w.start)}: {w.created} created, {w.resolved} resolved">
						<span class="w-[min(0.75rem,35%)] rounded-t-sm bg-[var(--st-new)]" style:height="{(w.created / peak) * 100}%"></span>
						<span class="w-[min(0.75rem,35%)] rounded-t-sm bg-[var(--st-done)]" style:height="{(w.resolved / peak) * 100}%"></span>
					</div>
				{/each}
			</div>
			<div class="-mt-2 flex gap-1 text-tiny text-text-faint">
				{#each weeks as w, n (w.start.getTime())}<span class="flex-1 text-center tabular-nums">{n % 3 === 2 ? day(w.start) : ''}</span>{/each}
			</div>
			{#if !issues.some((i) => i.resolved !== undefined)}<p class="text-small text-text-faint">Resolved dates come with the next sync.</p>{/if}
			{/if}
		</section>

		{#if big.length}
			{@const stalled = big.filter((e) => ago(e.last) > STILL).length}
			<section class="group/card flex min-w-0 flex-col gap-1 rounded-lg border bg-card p-3">
				<div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 {open('epics') ? 'mb-1' : ''}">
					<h3 class="flex items-center gap-1.5 font-medium">Open epics <span class="font-normal text-text-faint tabular-nums">{big.length}</span>{@render info("Open epics of this view with their issues by status: grey to do, amber in progress, blue done. The date is the last change to the epic or any of its issues; amber when 30+ days ago. The longest still first.")}{@render eye('epics')}</h3>
					{#if open('epics')}<span class="text-small text-text-faint">{stalled ? `${stalled} still for ${STILL}+ days · ` : ''}the longest still first</span>{/if}
				</div>
				{#if open('epics')}
				<div class="flex max-h-[calc(10*var(--h-row))] flex-col overflow-x-hidden overflow-y-auto max-md:max-h-none max-md:overflow-visible">
					{#each big as e (e.issue.key)}
						{@const done = e.total ? Math.round((e.counts.done / e.total) * 100) : 0}
						<button class="flex h-row w-full min-w-0 shrink-0 items-center gap-2 rounded-md px-1 text-left hover:bg-hover" onclick={() => onopen(e.issue.key)}>
							<StatusIcon cat={e.issue.status.cat} name={e.issue.status.name} />
							<span class="min-w-0 flex-1 truncate">{e.issue.summary}</span>
							<span class="flex w-[min(12rem,30%)] shrink-0 items-center">
								{#if e.total}{@render bar(e.counts, e.total, `${e.counts.done} of ${e.total} done · ${e.counts.indeterminate} in progress`)}{:else}<span class="text-small text-text-faint">no issues</span>{/if}
							</span>
							<span class="w-9 shrink-0 text-right text-small text-text-muted tabular-nums">{e.total ? `${done}%` : ''}</span>
							{#if has('assignee')}<Avatar user={e.issue.assignee} />{/if}
							<span class="w-14 shrink-0 text-right text-small tabular-nums {ago(e.last) > STILL ? 'text-warning' : 'text-text-faint'}" title="Last change to it or its issues">{day(e.last)}</span>
						</button>
					{/each}
				</div>
				<p class="text-tiny text-text-faint">An epic's issues as far as the cache has them: those in no synced view are left out until it is opened.</p>
				{/if}
			</section>
		{/if}

		{#if stake.new + stake.indeterminate + stake.done}
			<!-- money some write in titles ("[$5K Uplift]"): what waits, what is under way, what shipped -->
			<section class="group/card flex flex-col gap-2 rounded-lg border bg-card p-3">
				<h3 class="flex items-center gap-1.5 font-medium">Value in titles{@render info("Money written in titles, as \"[$5K Uplift]\", summed by status: what waits, what is under way, what shipped; under it the issues, the most first. Dropped issues left out.")}{@render eye('value')}<span class="ml-auto font-normal text-text-faint tabular-nums">{worth.length}</span></h3>
				{#if open('value')}
				<div class="flex">{@render bar(stake, stake.new + stake.indeterminate + stake.done, CATS.map((c) => `${usd(stake[c])} ${CAT_LABEL[c].toLowerCase()}`).join(' · '))}</div>
				<div class="flex flex-wrap gap-x-4 gap-y-1 text-small text-text-muted">
					{#each CATS as c (c)}<span class="flex items-center gap-1.5"><span class="size-2 rounded-full" style:background={COLOR[c]}></span>{CAT_LABEL[c]} <span class="text-text tabular-nums">{usd(stake[c])}</span></span>{/each}
				</div>
				<!-- the issues the sums come from, the most first -->
				<div class="-mx-3 flex max-h-[calc(8*var(--h-row))] flex-col overflow-x-hidden overflow-y-auto max-md:max-h-none max-md:overflow-visible">
					{#each worth as i (i.key)}{@render issueRow(i, (x) => usd(money(x.summary)), () => 'text-text')}{/each}
				</div>
				{/if}
			</section>
		{/if}

		{#if dated.measured}
			<section class="group/card flex min-w-0 flex-col gap-2 rounded-lg border bg-card p-3">
				<h3 class="flex items-center gap-1.5 font-medium">On time{@render info("Done issues with a due date: on time when resolved by the end of that day (resolution date, else when it went to Done), or over the weekend after it. Late ones by how many business days past it, the latest first. Coverage: how many of the done issues had a due date at all.")}{@render eye('ontime')}<span class="ml-auto font-normal text-text-faint tabular-nums">{dated.late.length} late</span></h3>
				{#if open('ontime')}
					<div class="flex flex-wrap items-baseline gap-x-6 gap-y-1">
						<span><span class="text-2xl font-medium tabular-nums">{pct(dated.onTime / dated.measured)}</span> <span class="text-small text-text-muted">on time · {dated.onTime} of {dated.measured}</span></span>
						{#if dated.late.length}<span class="text-small text-text-muted">late by <span class="text-text tabular-nums">{bd(dated.median)}</span> median · <span class="text-text tabular-nums">{bd(dated.p85)}</span> 85%</span>{/if}
						<span class="text-small text-text-muted"><span class="text-text tabular-nums">{pct(dated.coverage)}</span> of done issues had a due date</span>
					</div>
					<div class="flex"><span class="flex h-2 min-w-0 flex-1 gap-[2px]"><span class="h-full rounded-sm bg-[var(--st-done)]" style:width={pct(dated.onTime / dated.measured)}></span>{#if dated.late.length}<span class="h-full flex-1 rounded-sm bg-danger"></span>{/if}</span></div>
					{#if dated.late.length}
						<div class="-mx-3 flex max-h-[calc(8*var(--h-row))] flex-col overflow-x-hidden overflow-y-auto max-md:max-h-none max-md:overflow-visible">
							{#each dated.late as l (l.issue.key)}{@render issueRow(l.issue, () => `late by ${bd(l.by)}`, () => 'text-danger')}{/each}
						</div>
					{/if}
				{/if}
			</section>
		{/if}

		<div class="grid grid-cols-2 gap-4 max-lg:grid-cols-1">
			{#each leads as l (l.title)}
				{@const max = Math.max(1, ...l.rows.map((r) => r.p85))}
				<section class="group/card flex min-w-0 flex-col gap-1 rounded-lg border bg-card p-3">
					<div class="flex items-center justify-between gap-2 {open(l.title) ? 'mb-1' : ''}">
						<h3 class="flex items-center gap-1.5 font-medium">{l.title}{@render info("Business days (Monday to Friday) from created to resolved, of the issues done. The solid bar is the median (half took less), the light one the 85th percentile (85% took less). Hover a row for how many issues.")}{@render eye(l.title)}</h3>
						{#if open(l.title)}<span class="text-small text-text-faint">business days, median · 85%</span>{/if}
					</div>
					{#if open(l.title)}
					<div class="flex max-h-[calc(8*var(--h-row))] flex-col overflow-x-hidden overflow-y-auto max-md:max-h-none max-md:overflow-visible">
						{#each l.rows as r (r.label)}
							<div class="flex h-row shrink-0 items-center gap-2 px-1" data-tip="{r.n} done: half in {Math.round(r.median)} days or less, 85% in {Math.round(r.p85)}">
								<span class="w-24 shrink-0 truncate">{r.label}</span>
								<!-- the median solid, the 85th percentile a lighter run past it -->
								<span class="relative h-2 min-w-0 flex-1">
									<span class="absolute inset-y-0 left-0 rounded-sm bg-[var(--st-done)] opacity-30" style:width="{(r.p85 / max) * 100}%"></span>
									<span class="absolute inset-y-0 left-0 rounded-sm bg-[var(--st-done)]" style:width="{(r.median / max) * 100}%"></span>
								</span>
								<span class="w-16 shrink-0 text-right text-text-muted tabular-nums">{Math.round(r.median)} · {Math.round(r.p85)}</span>
							</div>
						{:else}
							<p class="px-1 text-text-faint">{l.all.length ? `Fewer than ${MIN_LEAD} done of each` : 'Nothing resolved yet'}</p>
						{/each}
					</div>
					{#if l.rows.length < l.all.length}<p class="px-1 text-tiny text-text-faint">{l.all.length - l.rows.length} with fewer than {MIN_LEAD} done left out</p>{/if}
					{/if}
				</section>
			{/each}
		</div>

		<div class="grid {splits.length === 4 ? 'grid-cols-2' : 'grid-cols-3'} gap-4 max-lg:grid-cols-1">
			{#each splits as s (s.by)}
				{@const max = Math.max(1, ...s.rows.map((r) => r.total))}
				<section class="group/card flex min-w-0 flex-col gap-1 rounded-lg border bg-card p-3">
					<h3 class="flex items-center gap-1.5 font-medium {open(s.by) ? 'mb-1' : ''}">{s.title}{@render info("This view's issues per value by status: grey to do, amber in progress, blue done. The most open first; a row's click searches Jira for exactly its issues.")}{@render eye(s.by)}</h3>
					<!-- every row, eight tall: the rest scrolls -->
					{#if open(s.by)}
					<div class="flex max-h-[calc(8*var(--h-row))] flex-col overflow-x-hidden overflow-y-auto max-md:max-h-none max-md:overflow-visible">
						{#each s.rows as r (r.id)}
							<!-- ponytail: no click on a team: its JQL field's name differs per site -->
							{@const by = s.by === 'team' ? undefined : s.by}
							<button class="flex h-row w-full min-w-0 shrink-0 items-center gap-2 rounded-md px-1 text-left enabled:hover:bg-hover" disabled={!by} title={by ? `Search for these ${r.total} issues` : undefined} onclick={() => by && onsearch(clauseOf(by, r.id), $period)}>
								{#if s.by === 'assignee'}<Avatar user={r.user ?? null} />{/if}
								<span class="w-24 shrink-0 truncate">{r.label}</span>
								{@render bar(r.counts, max, tip(r))}
								<span class="w-6 shrink-0 text-right text-text-muted tabular-nums">{r.total}</span>
							</button>
						{/each}
					</div>
					{/if}
				</section>
			{/each}
		</div>

		<div class="grid grid-cols-2 gap-4 max-lg:grid-cols-1">
			<!-- due today in amber, past due in red -->
			{@render issueRows('due', 'Due today or overdue', 'Issues not Done whose due date is today (amber) or past (red), the longest overdue first.', late, (i) => (i.due === today() ? 'due today' : `due ${day(i.due!)}`), (i) => (i.due === today() ? 'text-warning' : 'text-danger'))}
			{@render issueRows('untouched', `Untouched for ${STALE}+ days`, `Issues not Done that nobody changed for ${STALE} days or more, the oldest first.`, idle, (i) => day(i.updated))}
		</div>
	</div>
</div>
