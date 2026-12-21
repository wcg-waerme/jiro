<script lang="ts">
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import Ellipsis from '@lucide/svelte/icons/ellipsis';
	import { Resizer } from '#lib/shared/components/resizer/index.ts';
	import { untrack, type Snippet } from 'svelte';
	import { rowsOf, type Group } from '#lib/modules/issue/model/grouping.ts';
	import type { Prop } from '#lib/modules/issue/components/prop-picker/index.ts';
	import type { Cat, Issue } from '#lib/shared/jira/api.ts';
	import { kept, rem } from '#lib/shared/helpers/ui.ts';
	import { GroupIcon, IssueBranch, IssueContext, IssueMark, SubgroupHeading } from '#lib/modules/issue/components/issue-list/index.ts';
	import { Avatar } from '#lib/shared/components/avatar/index.ts';
	import { JiraIcon } from '#lib/shared/components/jira-icon/index.ts';
	import { StatusIcon } from '#lib/modules/issue/components/status-icon/index.ts';
	import { dateOf, dayOf, months, span, today } from '#lib/modules/issue/model/index.ts';

	// Jira's Timeline: the list's groups and rows, each issue a bar from its start date to its due date on the months
	// around them; one date, a diamond on it. The issues with neither wait at the end, folded.
	let {
		groups,
		show,
		unread,
		selected,
		onselect,
		onstatus,
		marked,
		onmark,
		branch,
		onfold,
		onprop
	}: { groups: Group[]; branch?: Snippet<[string]>; /** The properties a row shows (Display): the ones its narrow column has room for, TIMELINE_PROPS. */ show: string[]; /** Updated since last looked at: its title bold. */ unread: (i: Issue) => boolean; selected: string | null; onselect: (key: string) => void; marked: string[]; onmark: (key: string, range: boolean) => void; onfold: (items: Issue[]) => void; /** A row's status icon clicked: its picker, under it. */ onstatus: (el: Element, issue: Issue) => void; /** Its priority or assignee clicked, as in the list. */ onprop: (el: Element, issue: Issue, prop: Prop) => void } = $props();
	const has = (p: string) => show.includes(p);

	const gutter = $derived(!!branch && groups.some((g) => g.parents?.size));
	const checked = $derived(new Set(marked));
	const touch = matchMedia('(pointer: coarse)').matches;
	function click(e: MouseEvent, issue: Issue) {
		const icon = (e.target as Element).closest('[data-status]');
		const prop = (e.target as Element).closest<HTMLElement>('[data-prop]');
		if (e.metaKey || e.ctrlKey || e.shiftKey || (touch && marked.length) || (e.target as Element).closest('[data-mark]')) onmark(issue.key, e.shiftKey);
		else if (prop) onprop(prop, issue, prop.dataset.prop as Prop);
		else if (icon) onstatus(icon, issue);
		else onselect(issue.key);
	}

	type Zoom = 'weeks' | 'months' | 'quarters';
	const ZOOMS: [Zoom, string][] = [['weeks', 'Weeks'], ['months', 'Months'], ['quarters', 'Quarters']];
	/** How wide a day is at each zoom, in rem. */
	const WIDTH: Record<Zoom, number> = { weeks: 2.25, months: 0.6, quarters: 0.25 };
	const zoom = kept<Zoom>('timelineZoom', 'months');
	const w = $derived(WIDTH[$zoom] ?? WIDTH.months);

	const COLOR: Record<Cat, string> = { new: 'var(--st-new)', indeterminate: 'var(--st-progress)', done: 'var(--st-done)' };
	// One split controls the header, row labels and grid. A fold re-clamps it to leave dates visible.
	let available = $state(0);
	let preferred = $state<number>();
	const compact = $derived(available < 42 * rem());
	const initial = $derived(compact ? 10 : 20);
	const maximum = $derived(Math.min(36, Math.max(9, available / rem() - 6)));
	const split = $derived(Math.min(maximum, preferred ?? initial));
	const stacked = $derived(split < 18 || (split < 22 && groups.some((g) => g.depth)));
	const SIDE = 'w-[var(--labels)]';
	const NONE = '~undated';
	// a group's heading band, as the list's
	const BAND = 'bg-[color-mix(in_srgb,var(--hover)_80%,var(--surface))]';

	const now = dayOf(today());
	const rows = $derived.by(() => {
		// In a hierarchy or subgroup the undated rows belong beside their siblings, even without a bar.
		if (groups.some((g) => g.heads || g.depth)) return groups.filter((g) => g.issues.length);
		const dated = groups.map((g) => ({ ...g, issues: g.issues.filter((i) => span(i)) })).filter((g) => g.issues.length);
		const undated = groups.flatMap((g) => g.issues.filter((i) => !span(i)));
		return undated.length ? [...dated, { id: NONE, label: 'No dates', issues: undated } as Group] : dated;
	});
	const cal = $derived(months(groups.flatMap((g) => g.issues.map(span).filter((s): s is [number, number] => !!s)), now));
	const from = $derived(cal[0].start);
	const days = $derived(cal.reduce((n, m) => n + m.days, 0));
	const x = (d: number) => `${(d - from) * w}rem`;
	// the days named under the months: each by weeks, Mondays by months, none by quarters
	const ticks = $derived($zoom === 'quarters' ? [] : Array.from({ length: days }, (_, n) => from + n).filter((d) => $zoom === 'weeks' || (d + 4) % 7 === 1));
	const fmt = (d: number) => dateOf(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
	const when = (i: Issue, [a, b]: [number, number]) => (i.start && i.due ? `${fmt(a)} – ${fmt(b)}` : i.due ? `Due ${fmt(a)}` : `Starts ${fmt(a)}`);

	// a group folded or unfolded by hand; untouched, Done and the undated start folded
	let collapsed = $state<Record<string, boolean>>({});
	const folded = (g: Group) => (collapsed[g.id] ?? ((g.id === NONE || g.cat === 'done') && !g.issues.some((i) => i.key === selected))) && !g.issues.some((i) => checked.has(i.key));

	// today a third of the way across the bars: on opening and on each zoom, not as the issues change
	let scroller = $state<HTMLElement>();
	let side = $state<HTMLElement>();
	const toToday = () => scroller && (scroller.scrollLeft = (now - from) * w * rem() - (scroller.clientWidth - (side?.offsetWidth ?? 0)) / 3);
	$effect(() => {
		void $zoom;
		if (scroller) untrack(toToday);
	});
	// ponytail: every dated row renders; the list's row budget if a
	// view with thousands of dated issues opens slowly
</script>

{#snippet leading(i: Issue)}
	{#if has('priority')}<span class="-m-1 grid w-6 shrink-0 place-items-center rounded p-1 hover:bg-selected" data-prop="priority" title="Change priority (P)">{#if i.priority && i.priorityIcon}<JiraIcon url={i.priorityIcon} title={i.priority} />{:else if i.priority}<span class="text-tiny" title={i.priority}>{i.priority[0]}</span>{:else}<Ellipsis class="size-icon-sm text-text-faint" aria-label="No priority" />{/if}</span>{/if}
	{#if has('key')}<span class="min-w-0 max-w-16 truncate text-text-muted tabular-nums">{i.key}</span>{/if}
{/snippet}
{#snippet status(i: Issue)}
	{#if has('status')}<span class="-m-1 grid shrink-0 place-items-center rounded p-1 hover:bg-selected" data-status title="Change status (S)"><StatusIcon cat={i.status.cat} name={i.status.name} /></span>{/if}
{/snippet}
{#snippet kind(i: Issue)}
	{#if has('type')}<span class="shrink-0 place-items-center"><JiraIcon url={i.typeIcon} title={i.type} /></span>{/if}
{/snippet}
{#snippet assigned(i: Issue)}
	{#if has('assignee')}<span class="-m-1 grid shrink-0 place-items-center rounded-full p-1 hover:bg-selected" data-prop="assignee" title="Assign (A)"><Avatar user={i.assignee} /></span>{/if}
{/snippet}

<div class="flex min-h-0 min-w-0 flex-1 flex-col" bind:clientWidth={available} style:--labels={split + "rem"}>
	<div data-issue-scroll="timeline" bind:this={scroller} class="min-h-0 flex-1 overflow-auto pb-[calc(0.75rem+var(--page-bottom)+var(--tab-bar)+var(--bulk,0rem))]">
		<div class="relative w-max min-w-full">
			<header class="sticky top-0 z-[3] flex border-b bg-surface">
				<div bind:this={side} class="sticky left-0 z-[1] flex shrink-0 items-center gap-1 border-r bg-surface px-2 {SIDE}">
					{#if split < 19}
						<select aria-label="Timeline zoom" class="h-control min-w-0 flex-1 truncate rounded-md border bg-surface text-control" bind:value={$zoom}>
							{#each ZOOMS as [z, label] (z)}<option value={z}>{label}</option>{/each}
						</select>
					{:else}
					<div class="flex rounded-md border p-0.5">
						{#each ZOOMS as [z, label] (z)}
							<button class="h-chip rounded-sm px-2 text-control {$zoom === z ? 'bg-selected text-text' : 'text-text-muted hover:text-text'}" aria-pressed={$zoom === z} title={label} onclick={() => zoom.set(z)}><span class="max-md:hidden">{label}</span><span class="md:hidden">{label[0]}</span></button>
						{/each}
					</div>
					{/if}
					<button class="mr-1 h-chip rounded-md px-1.5 text-control text-text-muted hover:bg-hover hover:text-text" onclick={toToday}>Today</button>
					<Resizer bind:width={() => split, (value) => (preferred = value)} min={9} max={maximum} {initial} edge="right" label="Resize timeline" />
				</div>
				<div class="relative h-12 shrink-0" style:width="{days * w}rem">
					<!-- a month's name keeps to the left edge while its month is in sight (clip, not hidden: sticky needs it) -->
					{#each cal as m (m.start)}
						<span class="absolute top-0 h-6 overflow-x-clip border-l text-small leading-6 text-text-muted" style:left={x(m.start)} style:width="{m.days * w}rem"><span class="sticky left-[var(--labels)] px-1.5 whitespace-nowrap">{m.label}</span></span>
					{/each}
					{#each ticks as d (d)}
						<span class="absolute top-6 h-6 pl-1 text-tiny leading-6 tabular-nums {d === now ? 'font-medium text-link' : 'text-text-faint'}" style:left={x(d)}>{dateOf(d).getUTCDate()}</span>
					{/each}
				</div>
			</header>

			<div class="relative">
				<!-- the months' lines and today's, under the bars and the left column -->
				<div class="pointer-events-none absolute inset-y-0 left-[var(--labels)]" style:width="{days * w}rem">
					{#each cal as m (m.start)}<div class="absolute inset-y-0 border-l" style:left={x(m.start)}></div>{/each}
					<div class="absolute inset-y-0 w-[2px] -translate-x-1/2 bg-link" style:left="calc({x(now)} + {w / 2}rem)"></div>
				</div>

				{#each rows as g (g.id)}
					<button class="flex h-9 w-full items-center text-left text-text max-md:h-12 {BAND}" aria-expanded={!folded(g)} onclick={() => { if ((collapsed[g.id] = !folded(g))) onfold(g.issues); }}>
						<!-- opaque too: the months' lines pass under it -->
						<span class="sticky left-0 z-[1] flex h-full shrink-0 items-center gap-2 pl-2.5 {BAND} {SIDE}">
							<ChevronRight class="size-3.5 text-text-faint transition {folded(g) ? '' : 'rotate-90'}" />
							<GroupIcon icon={g.icon} />
							<span class="truncate font-medium" title={g.label}>{g.label}</span>
							<span class="text-text-faint tabular-nums">{g.issues.length}</span>
						</span>
					</button>
					{#if !folded(g)}
						{#each rowsOf(g) as i (i.key)}
							{@const head = g.heads?.get(i.key)}
							{@const depth = g.depth?.get(i.key)}
							{#if head}
								<div class="sticky left-0 z-[1] border-r bg-surface pl-3 {SIDE}"><SubgroupHeading {head} /></div>
							{/if}
							{#if 'context' in i}
								<div class="sticky left-0 z-[1] border-r bg-surface {SIDE}">
									<IssueContext row={i} {depth} status={has('status')} compact />
								</div>
							{:else}
								{@const s = span(i)}
								{@const parent = branch && g.parents?.has(i.key)}
								<div class={parent ? 'flex' : 'contents'}>
									{#if parent}{@render branch?.(i.key)}{/if}
									<!-- Keep the sticky column below its sibling disclosure button, even after horizontal scrolling. -->
									<button class="group/row isolate flex {stacked ? 'h-12' : 'h-9'} w-full select-none [-webkit-user-select:none] [-webkit-touch-callout:none] **:select-none **:[-webkit-user-select:none] **:[-webkit-touch-callout:none] text-left max-md:h-12 scroll-mt-12 scroll-mb-[calc(var(--page-bottom)+var(--tab-bar)+var(--bulk,0rem))] {checked.has(i.key) ? 'bg-selected' : selected === i.key ? 'bg-accent-tint' : 'mouse-hover:bg-hover'}" data-key={i.key} data-depth={depth} aria-current={selected === i.key ? 'true' : undefined} aria-pressed={checked.has(i.key)} aria-keyshortcuts="X" onclick={(e) => click(e, i)}>
										<!-- opaque, so the bars scroll under it; its tint inside -->
										<span class="sticky left-0 z-[1] shrink-0 border-r bg-surface {SIDE}">
											<span class="flex h-full items-center gap-2 pr-3 pl-4 max-md:gap-1 max-md:px-2 {gutter ? '!pl-9' : ''} {selected === i.key ? 'inset-ring-1 inset-ring-accent/60' : ''} {checked.has(i.key) ? 'bg-selected' : selected === i.key ? 'bg-accent-tint' : ''}">
												{#if stacked}
													<span class="flex min-w-0 flex-1 flex-col justify-center">
														<span class="flex items-center gap-1">
															{#if depth && i.parent}<IssueBranch {depth} parent={i.parent.key} compact />{/if}
															<span class="min-w-0 truncate text-text {unread(i) ? 'font-medium' : ''}">{i.summary}</span>
														</span>
														<span class="flex min-w-0 items-center gap-1 text-tiny">
															<IssueMark checked={checked.has(i.key)} visible={!!marked.length} />
															{@render leading(i)}{@render status(i)}{@render kind(i)}{@render assigned(i)}
														</span>
													</span>
												{:else}
													<IssueMark checked={checked.has(i.key)} visible={!!marked.length} />
													{@render leading(i)}{@render status(i)}
													{#if depth && i.parent}<IssueBranch {depth} parent={i.parent.key} />{/if}
													{@render kind(i)}
													<span class="min-w-0 flex-1 truncate text-text {unread(i) ? 'font-medium' : ''}">{i.summary}</span>
													{@render assigned(i)}
												{/if}
											</span>
										</span>
										<span class="relative shrink-0" style:width="{days * w}rem">
											{#if s && !(i.start && i.due)}
												<span class="absolute top-1/2 size-3 -translate-1/2 rotate-45 rounded-xs" style:left="calc({x(s[0])} + {w / 2}rem)" style:background={COLOR[i.status.cat]} title={when(i, s)}></span>
											{:else if s}
												<span
													class="absolute top-1/2 flex h-6 -translate-y-1/2 items-center overflow-hidden rounded-md border px-1.5 text-tiny whitespace-nowrap text-text"
													style:left={x(s[0])}
													style:width="{(s[1] - s[0] + 1) * w}rem"
													style:border-color={COLOR[i.status.cat]}
													style:background="color-mix(in srgb, {COLOR[i.status.cat]} 25%, var(--surface))"
													title={when(i, s)}>{i.summary}</span
												>
											{/if}
										</span>
									</button>
								</div>
							{/if}
						{/each}
					{/if}
				{/each}
			</div>
		</div>
	</div>
</div>
