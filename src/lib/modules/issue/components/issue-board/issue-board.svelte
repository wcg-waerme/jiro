<script lang="ts">
	import Plus from '@lucide/svelte/icons/plus';
	import { onDestroy } from 'svelte';
	import { canRank, columns, rowsOf, type Column, type HierarchyContext, type Layout } from '#lib/modules/issue/model/grouping.ts';
	import type { BoardColumn, Issue, Status } from '#lib/shared/jira/api.ts';
	import { issues as byKey, linked, loadMr, moveTo, mrsOf, transitionsOf } from '#lib/modules/issue/model/index.ts';
	import { IssueBranch, IssueContext, IssueMark, SubgroupHeading } from '#lib/modules/issue/components/issue-list/index.ts';
	import { MrStatus } from '#lib/modules/issue/components/mr-status/index.ts';
	import { Avatar } from '#lib/shared/components/avatar/index.ts';
	import type { Prop } from '#lib/modules/issue/components/prop-picker/index.ts';
	import { color, day, dropBefore, nearEnd } from '#lib/shared/helpers/ui.ts';
	import { JiraIcon } from '#lib/shared/components/jira-icon/index.ts';
	import { StatusIcon } from '#lib/modules/issue/components/status-icon/index.ts';

	let {
		issues,
		display = {},
		context,
		show,
		unread,
		config,
		selected,
		onselect,
		oncreate,
		onerror,
		marked = [],
		onmark,
		onprop,
		onrank
	}: { issues: Issue[]; display?: Layout; context?: HierarchyContext; /** Updated since last looked at: a dot. */ unread: (i: Issue) => boolean; /** The properties a card shows (Display). */ show: string[]; /** Jira's columns, on a board view. */ config?: BoardColumn[]; selected: string | null; onselect: (key: string) => void; /** + on a column: a new issue that lands in it. */ oncreate?: (c: Column) => void; onerror: (e: unknown) => void; /** The cards marked for a change to all of them. */ marked?: string[]; /** ⌘/Ctrl-click marks a card or unmarks it, ⇧-click marks up to it (`range`). */ onmark?: (key: string, range: boolean) => void; /** A click on a card's assignee, priority or labels: a picker for it under `el`. */ onprop?: (el: HTMLElement, issue: Issue, prop: Prop) => void; /** A card dropped before or after another of its column, where the view is in Jira's rank; none: cards keep their order. */ onrank?: (key: string, to: { before: string } | { after: string }) => void } = $props();
	const prop = (e: MouseEvent) => (e.target as Element).closest<HTMLElement>('[data-prop]');

	// the cards' MRs, as the list asks for them
	$effect(() => {
		if (show.includes('mrs')) for (const i of issues) for (const u of mrsOf(i, $linked)) loadMr(u, i.key);
	});

	// with a mouse only: a finger held on a card opens its menu, as in the list
	const checked = $derived(new Set(marked));
	const touch = matchMedia('(pointer: coarse)').matches;
	// the card being dragged and the statuses its workflow lets it go to (they arrive with its transitions)
	let drag = $state<{ key: string; targets: Status[] } | null>(null);
	let over = $state<string | null>(null);
	// the card of `over` the dragged one would land before (null: after its last), where cards can be reordered
	let before = $state<string | null>(null);
	const home = (c: Column) => c.issues.some((i) => i.key === drag?.key);
	const cols = $derived(columns(issues, drag?.targets, config, display, context));
	const rank = $derived(canRank(display) ? onrank : undefined);
	const can = (c: Column) => !!drag && drag.targets.some((s) => c.statuses.includes(s.id));

	// a column renders its first cards, more as its end nears, and always down to the selected one: hundreds of cards
	// made at once cost a switch to the board a few hundred ms
	const CARDS = 30;
	let grown = $state<Record<string, number>>({});
	const room = (c: Column) => grown[c.id] ?? CARDS;
	// Clearing the selection must not unmount the restored card or reset its column's scroll.
	$effect.pre(() => {
		if (!selected) return;
		for (const c of cols) {
			const index = rowsOf(c).findIndex((i) => i.key === selected);
			if (index + CARDS > room(c)) grown[c.id] = index + CARDS;
		}
	});

	function dragstart(e: DragEvent, i: Issue) {
		e.dataTransfer!.effectAllowed = 'move';
		e.dataTransfer!.setData('text/plain', `${i.key} ${i.summary}`);
		// Let the browser take the card's picture before columns shift. Cached transitions may arrive before that frame.
		const token = ++attempt;
		let targets: Status[] = [];
		requestAnimationFrame(() => {
			if (token === attempt) drag = { key: i.key, targets };
		});
		transitionsOf(i.key).then((ts) => {
			if (token !== attempt) return;
			targets = ts.map((t) => t.to);
			if (drag?.key === i.key) drag = { key: i.key, targets };
		}).catch((e) => {
			if (token === attempt) onerror(e);
		});
	}

	let attempt = 0;
	let closed = false;
	function endDrag() {
		attempt++;
		drag = over = before = null;
	}
	onDestroy(() => {
		closed = true;
		attempt++;
	});

	async function drop(e: DragEvent, c: Column) {
		e.preventDefault();
		const key = drag?.key;
		const to = before;
		const here = home(c);
		const allowed = here ? !!rank : can(c);
		endDrag();
		if (!key || !allowed) return;
		try {
			if (!here) {
				await moveTo(key, c.statuses);
				// A cancelled transition form must not reorder the issue in its original column.
				const moved = byKey.get()[key];
				if (closed || !moved || !c.statuses.includes(moved.status.id)) return;
			}
			const last = c.issues.findLast((i) => i.key !== key);
			if (rank && (to || last)) rank(key, to ? { before: to } : { after: last!.key });
		} catch (e) {
			onerror(e);
		}
	}
</script>

<!-- one surface, as in Linear and the list: a column is a faint tint with no frame, the cards on it the only boxes -->
<div data-issue-scroll="board" class="flex min-h-0 min-w-0 flex-1 gap-4 overflow-x-auto px-3 pb-3 max-md:snap-x max-md:snap-mandatory max-md:scroll-px-3">
	{#each cols as c (c.id)}
		<section
			class="flex w-80 max-w-[calc(100%-1.5rem)] min-w-0 shrink-0 snap-start flex-col rounded-xl transition-colors {over === c.id && !home(c) ? 'bg-accent-tint ring-1 ring-accent/40' : 'bg-column'} {drag && !can(c) && !home(c) ? 'opacity-50' : ''}"
			ondragover={(e) => (home(c) ? rank : can(c)) && (e.preventDefault(), (over = c.id), (before = rank ? dropBefore(e, e.currentTarget, drag?.key) : null))}
			ondragleave={(e) => !(e.currentTarget as Element).contains(e.relatedTarget as Node) && (over = null)}
			ondrop={(e) => drop(e, c)}
			aria-label={c.name}
		>
			<div class="flex h-12 shrink-0 items-center gap-2.5 px-4 text-text">
				<StatusIcon cat={c.cat} name={c.name} />
				<span class="truncate font-medium">{c.name}</span>
				<span class="text-text-faint tabular-nums">{c.issues.length}</span>
				{#if oncreate && c.statuses.length}
					<button class="-mr-1.5 ml-auto grid size-control shrink-0 place-items-center pointer-coarse:size-11 rounded-md text-text-faint hover:bg-hover hover:text-text" aria-label="New issue in {c.name}" title="New issue in {c.name}" onclick={() => oncreate(c)}><Plus class="size-icon" /></button>
				{/if}
			</div>
			<div data-issue-scroll="column-{c.id}" class="flex min-h-0 min-w-0 flex-1 flex-col gap-1.5 overflow-y-auto px-2 pb-[calc(0.5rem+var(--page-bottom)+var(--tab-bar)+var(--bulk,0rem))]">
				{#each rowsOf(c).slice(0, room(c)) as i (i.key)}
					{@const head = c.heads?.get(i.key)}
					{@const depth = c.depth?.get(i.key)}
					{#if head}<SubgroupHeading {head} />{/if}
					{#if 'context' in i}
						<IssueContext row={i} {depth} status={show.includes('status')} compact />
					{:else}
						<!-- where the dragged card would land: a line of no height of its own (its margins take back it and its gap) -->
						{#if rank && drag && over === c.id && before === i.key}<div class="-my-1 h-0.5 shrink-0 rounded-full bg-accent" data-drop-line></div>{/if}
						<div class={depth ? 'flex min-w-0 shrink-0 gap-1.5' : 'contents'}>
							{#if depth && i.parent}<IssueBranch {depth} parent={i.parent.key} compact />{/if}
							<button
								class="group/row flex min-w-0 shrink-0 {depth ? 'flex-1' : ''} cursor-grab flex-col scroll-mb-[calc(var(--page-bottom)+var(--tab-bar)+var(--bulk,0rem))] gap-2 select-none [-webkit-user-select:none] [-webkit-touch-callout:none] **:select-none **:[-webkit-user-select:none] **:[-webkit-touch-callout:none] rounded-lg border px-3 py-2.5 text-left active:cursor-grabbing shadow-[0_0_0_1px_var(--raised-edge),0_1px_3px_rgb(0_0_0/0.08)] {checked.has(i.key) ? 'bg-selected' : 'bg-raised mouse-hover:bg-raised-hover'} {selected === i.key ? 'border-accent' : 'border-transparent'} {drag?.key === i.key ? 'opacity-40' : ''}"
								data-key={i.key}
								data-depth={depth}
								draggable={!touch}
								ondragstart={(e) => dragstart(e, i)}
								ondragend={endDrag}
								aria-current={selected === i.key ? 'true' : undefined}
								aria-pressed={onmark ? checked.has(i.key) : undefined}
								aria-keyshortcuts={onmark ? 'X' : undefined}
								onclick={(e) => {
									const p = onprop && prop(e);
									if (onmark && (e.metaKey || e.ctrlKey || e.shiftKey || (touch && marked.length) || (e.target as Element).closest('[data-mark]'))) onmark(i.key, e.shiftKey);
									else if (p) onprop!(p, i, p.dataset.prop as Prop);
									else onselect(i.key);
								}}
							>
								<!-- Linear's card: the key, when and who; the title; the properties only if there are any -->
								<span class="flex min-w-0 flex-col gap-1">
									{#if (onmark && (!touch || marked.length)) || show.includes('key') || show.includes('assignee') || show.includes('updated') || unread(i)}
										<span class="flex h-5 min-w-0 items-center gap-1.5">
											{#if onmark}<IssueMark checked={checked.has(i.key)} visible={!!marked.length} />{/if}
											{#if show.includes('key')}<span class="truncate text-small text-text-muted tabular-nums">{i.key}</span>{/if}
											{#if unread(i)}<span class="size-1.5 shrink-0 rounded-full bg-accent" role="img" aria-label="Updated since you looked" title="Updated since you looked"></span>{/if}
											{#if show.includes('updated')}<span class="shrink-0 text-small text-text-faint" title="Updated {new Date(i.updated).toLocaleString()}">{show.includes('key') ? '· ' : ''}{day(i.updated)}</span>{/if}
											{#if show.includes('assignee')}<span class="-m-0.5 ml-auto shrink-0 rounded-full p-0.5 hover:bg-hover" data-prop="assignee"><Avatar user={i.assignee} /></span>{/if}
										</span>
									{/if}
									<span class="flex min-w-0 items-start gap-2">
										{#if show.includes('status')}<span data-status class="grid h-5 shrink-0 place-items-center"><StatusIcon cat={i.status.cat} name={i.status.name} /></span>{/if}
										<span class="line-clamp-3 min-w-0 text-ui leading-5 font-medium [overflow-wrap:anywhere] text-text">{i.summary}</span>
									</span>
								</span>
								<!-- a chip only around an icon Jira has: a priority without one would be an empty frame -->
								{#if (show.includes('reporter') && i.reporter) || show.includes('created') || (show.includes('due') && i.due) || (show.includes('priority') && i.priorityIcon) || (show.includes('type') && i.typeIcon) || (show.includes('labels') && i.labels.length) || (show.includes('mrs') && mrsOf(i, $linked).length)}
									<span class="flex min-w-0 flex-wrap items-center gap-1">
										{#if show.includes('due') && i.due}<span class="rounded-md border px-1 text-small text-text-muted" title="Due {i.due}">Due {day(i.due + 'T12:00:00')}</span>{/if}
										{#if show.includes('created')}<span class="text-small text-text-muted">Created {day(i.created)}</span>{/if}
										{#if show.includes('reporter') && i.reporter}<span class="truncate text-small text-text-muted">By {i.reporter.name}</span>{/if}
										{#if show.includes('priority') && i.priorityIcon}<span class="grid size-5 shrink-0 place-items-center rounded-full border hover:bg-hover" data-prop="priority"><JiraIcon url={i.priorityIcon} title={i.priority ?? ''} /></span>{/if}
										{#if show.includes('type') && i.typeIcon}<span class="grid size-5 shrink-0 place-items-center rounded-full border"><JiraIcon url={i.typeIcon} title={i.type} /></span>{/if}
										{#if show.includes('labels') && i.labels.length}
											<span class="flex min-w-0 max-w-full gap-1" data-prop="labels">{#each i.labels.slice(0, 2) as l (l)}<span class="flex h-5 max-w-28 min-w-0 items-center gap-1.5 rounded-full border px-2 text-tiny text-text-muted hover:bg-hover"><span class="size-1.5 shrink-0 rounded-full" style:background={color(l)}></span><span class="truncate">{l}</span></span>{/each}</span>
										{/if}
										{#if show.includes('mrs')}{#each mrsOf(i, $linked) as u (u)}<MrStatus url={u} compact />{/each}{/if}
									</span>
								{/if}
							</button>
						</div>
					{/if}
				{/each}
				{#if rank && drag && over === c.id && before === null && c.issues.length}<div class="-my-1 h-0.5 shrink-0 rounded-full bg-accent" data-drop-line></div>{/if}
				{#if room(c) < rowsOf(c).length}<div class="h-px shrink-0" {@attach nearEnd(() => (grown[c.id] = room(c) + CARDS))}></div>{/if}
			</div>
		</section>
	{/each}
</div>
