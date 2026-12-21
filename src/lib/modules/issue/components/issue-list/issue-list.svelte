<script lang="ts">
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import Ellipsis from '@lucide/svelte/icons/ellipsis';
	import Tag from '@lucide/svelte/icons/tag';
	import type { Snippet } from 'svelte';
	import { rowsOf, type Group } from '#lib/modules/issue/model/grouping.ts';
	import type { Prop } from '#lib/modules/issue/components/prop-picker/index.ts';
	import type { Issue } from '#lib/shared/jira/api.ts';
	import { color, day, nearEnd } from '#lib/shared/helpers/ui.ts';
	import { Avatar } from '#lib/shared/components/avatar/index.ts';
	import { JiraIcon } from '#lib/shared/components/jira-icon/index.ts';
	import { StatusIcon } from '#lib/modules/issue/components/status-icon/index.ts';
	import { MrStatus } from '#lib/modules/issue/components/mr-status/index.ts';
	import IssueMark from './issue-mark.svelte';
	import IssueBranch from './issue-branch.svelte';
	import IssueContext from './issue-context.svelte';
	import GroupIcon from './group-icon.svelte';
	import SubgroupHeading from './subgroup-heading.svelte';
	import { linked, loadMr, mrsOf } from '#lib/modules/issue/model/index.ts';

	let {
		groups,
		show,
		unread,
		selected,
		onselect,
		onstatus,
		onmove,
		marked = [],
		onmark,
		branch,
		onfold,
		onprop,
		more = false,
		onend,
		actions
	}: { groups: Group[]; branch?: Snippet<[string]>; /** Updated since last looked at: a dot. */ unread: (i: Issue) => boolean; /** The properties a row shows (Display). */ show: string[]; selected: string | null; onselect: (key: string) => void; onstatus: (el: Element, issue: Issue) => void; /** A row dropped on another group; none: rows stay put. */ onmove?: (key: string, g: Group) => void; /** The rows marked for a change to all of them. */ marked?: string[]; /** ⌘/Ctrl-click marks a row or unmarks it, ⇧-click marks up to it (`range`). */ onmark?: (key: string, range: boolean) => void; onfold?: (items: Issue[]) => void; /** A row's assignee, priority or labels clicked: their picker, under it. */ onprop?: (el: Element, issue: Issue, prop: Prop) => void; /** Jira has more issues than the list: its end, scrolled to, asks for them. */ more?: boolean; /** The next issues; true when some came. */ onend?: () => Promise<boolean>; /** At a group's heading's end: what can be done to the group (a sprint's start). */ actions?: Snippet<[Group]> } = $props();

	// the list's end, near the screen: the next issues, again while it stays in sight and some keep coming (a filter may
	// hide most of them); none came (offline, the end): no more till it comes into sight again
	let end = $state<HTMLElement>();
	$effect(() => {
		if (!end || !onend) return;
		let visible = false;
		let busy = false;
		const go = async () => {
			if (busy) return;
			busy = true;
			try {
				while (visible && (await onend()));
			} finally {
				busy = false;
			}
		};
		const io = new IntersectionObserver(([e]) => ((visible = e.isIntersecting), visible && go()), { rootMargin: '600px' });
		io.observe(end);
		return () => io.disconnect();
	});

	// the row being dragged to another group, and the group under it. ponytail: HTML drag and drop, as the board, and
	// with a mouse only: a finger held on a row opens its menu (status and the rest are there); a pointer-driven drag
	// if a touch screen needs one
	const checked = $derived(new Set(marked));
	const touch = matchMedia('(pointer: coarse)').matches;
	let drag = $state<string | null>(null);
	let over = $state<string | null>(null);
	const home = (g: Group) => g.issues.some((i) => i.key === drag);
	function drop(e: DragEvent, g: Group) {
		e.preventDefault();
		const key = drag;
		drag = over = null;
		if (key && !g.readOnly) onmove?.(key, g);
	}

	// a group folded or unfolded by hand; untouched, a Done one (the category, or a status in it) starts folded
	let collapsed = $state<Record<string, boolean>>({});
	// If a bulk change moves a marked issue into a collapsed group, keep the target visible.
	const folded = (g: Group) => (collapsed[g.id] ?? (g.cat === 'done' && !g.issues.some((i) => i.key === selected))) && !g.issues.some((i) => checked.has(i.key));
	/** Detail navigation needs the folded groups even beyond the current rendering limit. */
	export function foldedGroups() {
		return new Set(groups.filter(folded).map((g) => g.id));
	}
	const has = (p: string) => show.includes(p);
	// Reserve the same disclosure column for every row, including leaves in other groups.
	const gutter = $derived(!!branch && groups.some((g) => g.parents?.size));
	// the key column as wide as the longest key, so the status icons line up without a gap after DEMO-1
	const keyWidth = $derived(Math.max(0, ...groups.flatMap((g) => g.issues.map((i) => i.key.length))) + 1);

	// Keep interactive rows painted. With content-visibility:auto WebKit can skip their children
	// on blur after focus restoration, so a press on a checkbox turns into a click on the row.
	// the first rows render, more as the end nears, and always down to the selected one: a thousand rows made at once
	// cost a switch to the view a few hundred ms. A group heading counts as a row; groups past the budget wait whole
	const ROWS = 80;
	let limit = $state(ROWS);
	// Returning from detail can restore a row beyond the initial page. Keep those
	// rows mounted when the cursor clears, otherwise the browser clamps scrollTop.
	$effect.pre(() => {
		if (!selected) return;
		let n = 0;
		for (const g of groups) {
			if (folded(g) || !g.issues.length) n++;
			else for (const i of rowsOf(g)) {
				n++;
				if (i.key === selected) {
					if (n + ROWS > limit) limit = n + ROWS;
					return;
				}
			}
		}
	});
	/** How many rows of each group render; -1: not the group yet. */
	const room = $derived.by(() => {
		let left = limit;
		return groups.map((g) => {
			if (left <= 0) return -1;
			const n = folded(g) ? 0 : Math.min(left, rowsOf(g).length);
			left -= Math.max(n, 1);
			return n;
		});
	});
	const rest = $derived(groups.some((g, n) => room[n] === -1 || (!folded(g) && room[n] < rowsOf(g).length)));

	// the MRs the rendered rows link to, done ones too as Linear shows them (known once an issue was opened: its fields
	// hold the link); a folded group asks nothing (mr.model.ts asks four at a time)
	$effect(() => {
		if (has('mrs')) groups.forEach((g, n) => rowsOf(g).slice(0, Math.max(0, room[n])).forEach((i) => {
			if (!('context' in i)) mrsOf(i, $linked).forEach((u) => loadMr(u, i.key));
		}));
	});

	function click(e: MouseEvent, issue: Issue) {
		const icon = (e.target as Element).closest('[data-status]');
		const prop = (e.target as Element).closest<HTMLElement>('[data-prop]');
		if (onmark && (e.metaKey || e.ctrlKey || e.shiftKey || (touch && marked.length) || (e.target as Element).closest('[data-mark]'))) onmark(issue.key, e.shiftKey);
		else if (prop && onprop) onprop(prop, issue, prop.dataset.prop as Prop);
		else if (icon) onstatus(icon, issue);
		else onselect(issue.key);
	}
</script>

<!-- A narrow container moves metadata below the title. -->
<!-- one surface, as in Linear: a tinted band heads each group, the rows are told apart by air, not lines -->
<div class="@container flex min-h-0 flex-1 flex-col">
	<div data-issue-scroll="list" class="flex flex-1 flex-col overflow-y-auto px-1.5 pb-[calc(0.75rem+var(--page-bottom)+var(--tab-bar)+var(--bulk,0rem))]">
		{#each groups as g, n (g.id)}
			{#if room[n] !== -1}
			<!-- overflow-clip, not hidden: the heading stays sticky against the scroller -->
			<!-- a drop target for a row from another group; the rows are the controls -->
			<!-- svelte-ignore a11y_no_static_element_interactions -->
			<section
				class="shrink-0 overflow-clip rounded-md transition-colors {over === g.id ? 'bg-accent-tint' : ''}"
				ondragover={(e) => drag && !home(g) && (e.preventDefault(), (over = g.id))}
				ondragleave={(e) => !(e.currentTarget as Element).contains(e.relatedTarget as Node) && (over = null)}
				ondrop={(e) => drop(e, g)}
			>
				<!-- the band is opaque (hover over surface), so rows scroll under it unseen -->
				<!-- the chevron always shows, open or folded: a touch screen has no hover to reveal it -->
				<div class="sticky top-0 z-[1] mt-1.5 flex items-center rounded-md bg-[color-mix(in_srgb,var(--hover)_80%,var(--surface))] pr-1.5 max-md:mt-1 max-md:bg-surface">
					<button class="group flex h-9 min-w-0 flex-1 select-none items-center gap-2 pl-2.5 text-left text-text max-md:px-3.5 max-md:text-small max-md:text-text-muted" aria-expanded={!folded(g)} onclick={() => { if ((collapsed[g.id] = !folded(g))) onfold?.(g.issues); }}>
						<ChevronRight class="size-3.5 text-text-faint transition max-md:order-last {folded(g) ? '' : 'rotate-90'}" />
						<GroupIcon icon={g.icon} />
						<span class="truncate font-medium max-md:font-semibold">{g.label}</span>
						<span class="text-text-faint tabular-nums">{g.issues.length}</span>
					</button>
					{@render actions?.(g)}
				</div>
				{#if !folded(g)}
					{#each rowsOf(g).slice(0, room[n]) as i (i.key)}
						{@const head = g.heads?.get(i.key)}
						{@const depth = g.depth?.get(i.key)}
						{#if head}<div class="pl-4"><SubgroupHeading {head} /></div>{/if}
						{#if 'context' in i}
							<IssueContext row={i} {depth} status={has('status')} />
						{:else}
							{@const parent = branch && g.parents?.has(i.key)}
							<div class={parent ? 'flex' : 'contents'}>
								{#if parent}{@render branch?.(i.key)}{/if}
								<button
									class="group/row flex h-9 w-full min-w-0 items-center gap-3 rounded-md pr-3 pl-4 max-md:px-3.5 {gutter ? '!pl-9' : ''} text-left pointer-coarse:min-h-11 @max-[34rem]:h-auto @max-[34rem]:min-h-11 @max-[34rem]:gap-1.5 @max-[26rem]:flex-wrap @max-[34rem]:px-2 @max-[34rem]:py-1 select-none [-webkit-user-select:none] [-webkit-touch-callout:none] **:select-none **:[-webkit-user-select:none] **:[-webkit-touch-callout:none] scroll-mt-10 scroll-mb-[calc(var(--page-bottom)+var(--tab-bar)+var(--bulk,0rem))] {checked.has(i.key) ? 'bg-selected' : selected === i.key ? 'bg-accent-tint' : 'mouse-hover:bg-hover'} {selected === i.key ? 'inset-ring-1 inset-ring-accent/60' : ''} {drag === i.key ? 'opacity-40' : ''}"
									data-key={i.key}
									data-depth={depth}
									aria-current={selected === i.key ? 'true' : undefined}
									aria-pressed={onmark ? checked.has(i.key) : undefined}
									aria-keyshortcuts={onmark ? 'X' : undefined}
									draggable={!!onmove && !touch && !g.readOnly}
									ondragstart={(e) => (e.dataTransfer!.setData('text/plain', `${i.key} ${i.summary}`), requestAnimationFrame(() => (drag = i.key)))}
									ondragend={() => (drag = over = null)}
									onclick={(e) => click(e, i)}
								>
									{#if onmark}<IssueMark checked={checked.has(i.key)} visible={!!marked.length} />{/if}
									{#if has('priority')}<span class="-m-1 grid w-6 shrink-0 place-items-center rounded p-1 max-md:-my-3 max-md:py-3 {onprop ? 'hover:bg-selected' : ''}" data-prop="priority" title="Change priority (P)">{#if i.priority}<JiraIcon url={i.priorityIcon} title={i.priority} />{:else}<Ellipsis class="size-icon-sm text-text-faint" aria-label="No priority" />{/if}</span>{/if}
									{#if has('key')}<span class="shrink-0 truncate text-text-muted tabular-nums @max-[34rem]:hidden" style:width="{keyWidth}ch">{i.key}</span>{/if}
									{#if has('status')}<span class="-m-1 grid shrink-0 place-items-center rounded p-1 hover:bg-selected pointer-coarse:size-11 max-md:size-11" data-status title="Change status (S)"><StatusIcon cat={i.status.cat} name={i.status.name} /></span>{/if}
									{#if depth && i.parent}<IssueBranch {depth} parent={i.parent.key} />{/if}
									{#if has('type')}<JiraIcon url={i.typeIcon} title={i.type} />{/if}
									<!-- the title and the chips give way together, as Linear's: the longer the more; a chip down to its icon, its
									     text clipped, the title down to a few words -->
									<span class="min-w-24 flex-auto truncate @max-[34rem]:min-w-0 @max-[34rem]:flex-1 @max-[34rem]:whitespace-normal">
										{#if !has('key')}<span class="sr-only">{i.key} </span>{/if}
										<span class="text-text @max-[34rem]:line-clamp-2 @max-[34rem]:[overflow-wrap:anywhere] {unread(i) ? 'font-medium' : ''}">{i.summary}</span>
										<span class="hidden truncate text-small text-text-muted @max-[34rem]:block empty:!hidden">
											{#if has('key')}<span class="mr-2 tabular-nums">{i.key}</span>{/if}
											{#if has('reporter') && i.reporter}<span class="mr-2">By {i.reporter.name}</span>{/if}
											{#if has('due') && i.due}<span class="mr-2">Due {day(i.due + 'T12:00:00')}</span>{/if}
											{#if has('created')}<span class="mr-2">Created {day(i.created)}</span>{/if}
											{#if has('updated')}<span>Updated {day(i.updated)}</span>{/if}
										</span>
									</span>
									{#if unread(i)}<span class="size-1.5 shrink-0 rounded-full bg-accent" role="img" aria-label="Updated since you looked" title="Updated since you looked"></span>{/if}
									<span class="flex min-w-0 items-center justify-end gap-1 overflow-x-clip @max-[34rem]:max-w-[22%] @max-[26rem]:order-last @max-[26rem]:max-w-full @max-[26rem]:basis-full @max-[26rem]:justify-start empty:hidden"><!-- clipped sideways only: a chip stands a little above and below the row's text -->
										{#if has('labels') && !i.labels.length && onprop}
											<!-- no labels: a faint tag on the row's hover, to add the first -->
											<span class="grid size-5 place-items-center rounded-full text-text-faint opacity-0 group-hover/row:opacity-100 pointer-coarse:hidden hover:bg-selected hover:text-text" data-prop="labels" title="Add labels (L)"><Tag class="size-icon-sm" /></span>
										{:else if has('labels') && i.labels.length}
											<span class="-my-1 flex min-w-0 items-center gap-1 overflow-hidden rounded-full p-0.5 {onprop ? 'hover:bg-selected' : ''}" data-prop="labels" title="Change labels (L)">
												{#each i.labels.slice(0, 2) as l (l)}
													<span class="flex h-5 max-w-32 min-w-5.5 items-center gap-1.5 overflow-hidden rounded-full border px-2 text-tiny text-text-muted" title={l}><span class="size-1.5 shrink-0 rounded-full" style:background={color(l)}></span><span class="min-w-0 truncate">{l}</span></span>
												{/each}
											</span>
										{/if}
										{#if has('mrs')}{#each mrsOf(i, $linked) as u (u)}<MrStatus url={u} compact />{/each}{/if}
									</span>
									{#if has('reporter') && i.reporter}<span class="shrink-0 @max-[34rem]:hidden" title="Reported by {i.reporter.name}"><Avatar user={i.reporter} /></span>{/if}
									{#if has('due') && i.due}<span class="shrink-0 text-small text-text-muted @max-[34rem]:hidden" title="Due {i.due}">Due {day(i.due + 'T12:00:00')}</span>{/if}
									{#if has('created')}<span class="shrink-0 text-small text-text-faint @max-[34rem]:hidden" title="Created {new Date(i.created).toLocaleString()}">{day(i.created)}</span>{/if}
									{#if has('assignee')}<span class="-m-1 grid shrink-0 place-items-center rounded-full p-1 pointer-coarse:size-11 max-md:size-11 {onprop ? 'hover:bg-selected' : ''}" data-prop="assignee" title="Assign (A)"><Avatar user={i.assignee} /></span>{/if}
									{#if has('updated')}<span class="w-12 shrink-0 text-right text-small text-text-faint @max-[34rem]:hidden" title="Updated {new Date(i.updated).toLocaleString()}">{day(i.updated)}</span>{/if}
								</button>
							</div>
						{/if}
					{/each}
				{/if}
			</section>
			{/if}
		{/each}
		{#if rest}<div class="h-px shrink-0" {@attach nearEnd(() => (limit += ROWS * 2))}></div>
		{:else if more}<p bind:this={end} class="flex h-9 shrink-0 items-center px-4 text-small text-text-faint" role="status">Loading more issues…</p>{/if}
	</div>
</div>
