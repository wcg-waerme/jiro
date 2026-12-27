<script lang="ts" module>
	export type Action = { id: string; label: string; hint?: string; run: () => void };
</script>

<script lang="ts">
	import { getAbortSignal } from 'svelte';
	import { page } from '$app/state';
	import { planningOf } from '#lib/shared/jira/planning.ts';
	import { visiblePlanning } from '#lib/modules/views/model/planning.model.ts';
	import { openPlanning } from '#lib/modules/views/components/planning/navigation.ts';
	import Bell from '@lucide/svelte/icons/bell';
	import Bug from '@lucide/svelte/icons/bug';
	import Calendar from '@lucide/svelte/icons/calendar';
	import ChartColumn from '@lucide/svelte/icons/chart-column';
	import ChartGantt from '@lucide/svelte/icons/chart-gantt';
	import CircleDashed from '@lucide/svelte/icons/circle-dashed';
	import Clock from '@lucide/svelte/icons/clock';
	import Columns3 from '@lucide/svelte/icons/columns-3';
	import Command from '@lucide/svelte/icons/command';
	import Copy from '@lucide/svelte/icons/copy';
	import ExternalLink from '@lucide/svelte/icons/external-link';
	import Eye from '@lucide/svelte/icons/eye';
	import Flag from '@lucide/svelte/icons/flag';
	import Inbox from '@lucide/svelte/icons/inbox';
	import Keyboard from '@lucide/svelte/icons/keyboard';
	import Link from '@lucide/svelte/icons/link';
	import List from '@lucide/svelte/icons/list';
	import PanelsTopLeft from '@lucide/svelte/icons/panels-top-left';
	import PenLine from '@lucide/svelte/icons/pen-line';
	import RefreshCw from '@lucide/svelte/icons/refresh-cw';
	import Rocket from '@lucide/svelte/icons/rocket';
	import Search from '@lucide/svelte/icons/search';
	import Kanban from '@lucide/svelte/icons/square-kanban';
	import SquarePen from '@lucide/svelte/icons/square-pen';
	import Tag from '@lucide/svelte/icons/tag';
	import Undo from '@lucide/svelte/icons/undo';
	import UserPen from '@lucide/svelte/icons/user-pen';
	import UserPlus from '@lucide/svelte/icons/user-plus';
	import { FIELDS, normalize, search, type Issue, type View } from '#lib/shared/jira/api.ts';
	import GoalIcon from '@lucide/svelte/icons/target';
	import ProjectMark from '@lucide/svelte/icons/box';
	import { boards, BUILTIN, DOCUMENTS, OBJECTS, PLANNING, availableFilters as filters, findFilters, INBOX, knownSpaces, loadCatalog, openFilter, RELEASES, releases, teamViews, viewScopes } from '#lib/modules/views/model/index.ts';
	import { sharedIcon } from '#lib/modules/views/components/view-sharing/index.ts';
	import { issues } from '#lib/modules/issue/model/index.ts';
	import Files from '@lucide/svelte/icons/files';
	import Boxes from '@lucide/svelte/icons/boxes';
	import { features, me, offline } from '#lib/modules/session/model/index.ts';
	import { Avatar } from '#lib/shared/components/avatar/index.ts';
	import { JiraIcon } from '#lib/shared/components/jira-icon/index.ts';
	import { ProjectIcon } from '#lib/shared/components/project-icon/index.ts';
	import { StatusIcon } from '#lib/modules/issue/components/status-icon/index.ts';

	let { actions, recent = [], onissue, onview, onsearch, onclose }: { actions: Action[]; /** Keys opened lately, the latest first: what an empty query offers first. */ recent?: string[]; onissue: (key: string) => void; onview: (id: string) => void; onsearch: (query: string) => void; onclose: () => void } = $props();

	type Entry = Action & { Icon?: typeof Command; issue?: Issue; space?: View; detail?: string };
	type Group = { name: string; entries: Entry[] };
	const icons: Record<string, typeof Command> = {
		documents: Files, objects: Boxes, goals: GoalIcon, projects: ProjectMark, mine: Inbox, reported: PenLine, recent: Clock, inbox: Bell, releases: Rocket, search: Search,
		status: CircleDashed, assign: UserPlus, assignee: UserPlus, priority: Flag, labels: Tag, copy: Link,
		jira: ExternalLink, time: Clock, watch: Eye, new: SquarePen, undo: Undo, keys: Keyboard,
		list: List, board: Columns3, insights: ChartColumn, timeline: ChartGantt, sync: RefreshCw,
		'start-field': Calendar, 'reviewer-field': UserPen, diagnostics: Copy, report: Bug
	};
	const destinations = $derived([...BUILTIN, INBOX, ...($me?.kind === 'cloud' ? PLANNING : []),
		...($features.confluence ? [DOCUMENTS] : []), ...($features.assets ? [OBJECTS] : []), RELEASES, { id: 'search', name: 'Search', jql: '' }]);

	const listId = $props.id();
	let dialog = $state<HTMLDialogElement>();
	let list = $state<HTMLDivElement>();
	let query = $state('');
	let highlighted = $state('');
	let remote = $state.raw<{ issues: Issue[]; filters: View[] }>();
	const term = $derived(query.trim());
	const searching = $derived(term.length >= 2 && !!$me && !$offline);

	const KEY = /^[a-z][a-z0-9_]*-\d+$/i;
	const local = $derived.by(() => {
		const q = term.toLowerCase();
		const all = Object.values($issues);
		const latest = (a: Issue, b: Issue) => b.updated.localeCompare(a.updated);
		if (!q) {
			const opened = recent.map((k) => $issues[k]).filter(Boolean).slice(0, 8);
			return [...opened, ...all.filter((i) => !opened.includes(i)).sort(latest)].slice(0, 8);
		}
		const words = q.split(/\s+/);
		const matches = all.flatMap((issue) => {
			const key = issue.key.toLowerCase();
			const title = issue.summary.toLowerCase();
			const score = key === q ? 0 : key.startsWith(q) ? 1 : title.startsWith(q) ? 2 : words.every((w) => title.includes(w)) ? 3 : -1;
			return score < 0 ? [] : [{ score, issue }];
		});
		return matches.sort((a, b) => a.score - b.score || latest(a.issue, b.issue)).slice(0, 20).map((m) => m.issue);
	});

	$effect(() => {
		const q = term;
		remote = undefined;
		if (!searching || !$me) return;
		// Invalidate outstanding replies even when the user types A, B and then A again.
		const signal = getAbortSignal();
		const kind = $me.kind;
		const t = setTimeout(async () => {
			void loadCatalog();
			const text = `text ~ "${q.replace(/["\\]/g, '\\$&')}*"`;
			// a key that doesn't exist makes Jira refuse the whole query: asked on its own
			const asks = [KEY.test(q) ? search(kind, `key = ${q.toUpperCase()}`, FIELDS, 1) : Promise.resolve([]), search(kind, `${text} ORDER BY updated DESC`, FIELDS, 20)];
			const [found, f] = await Promise.all([
				Promise.allSettled(asks).then((all) => all.flatMap((r) => (r.status === 'fulfilled' ? r.value : [])).map(normalize)),
				findFilters(q).catch(() => [])
			]);
			if (signal.aborted) return;
			// A user's choice wins. Otherwise only an exact issue key should displace a local match.
			if (!highlighted && !KEY.test(q)) highlighted = entries[0]?.id ?? '';
			remote = { issues: found, filters: f };
		}, 250);
		return () => clearTimeout(t);
	});

	const groups = $derived.by((): Group[] => {
		const q = term.toLowerCase();
		const more = remote?.issues ?? [];
		const exact = KEY.test(q) && ($issues[q.toUpperCase()] ?? more.find((i) => i.key.toLowerCase() === q));
		const found = new Map<string, Issue>();
		if (exact) found.set(exact.key, exact);
		for (const i of [...local, ...more]) if (!found.has(i.key)) found.set(i.key, i);
		const out: Group[] = [{
			name: q ? 'Issues' : 'Recent',
			entries: [...found.values()].map((issue) => ({ id: issue.key, label: issue.summary, issue, run: () => onissue(issue.key) }))
		}];
		if (q) {
			// Limit each kind separately. An exact space key also beats issue-key prefixes.
			const match = (items: readonly View[]) => items.filter((v) => v.name.toLowerCase().includes(q) || (v.id === 'documents' && q === 'docs'))
				.sort((a, b) => Number(b.name.toLowerCase() === q) - Number(a.name.toLowerCase() === q)).slice(0, 5);
			const view = (v: View, Icon: typeof Command, discovered = false): Entry => ({
				id: v.id, label: v.name, Icon: sharedIcon($viewScopes[v.id], $teamViews[v.id]?.symbol) ?? Icon,
				detail: $viewScopes[v.id] ?? ($teamViews[v.id] ? 'Shared' : v.release?.project),
				run: () => {
					if (discovered) openFilter(v);
					if (v.id === 'search') onsearch('');
					else onview(v.id);
				}
			});
			const spaces = $knownSpaces.filter((v) => v.name.toLowerCase().includes(q) || v.id.slice(2).toLowerCase().includes(q));
			const exactSpace = spaces.find((v) => v.id.slice(2).toLowerCase() === q) ?? spaces.find((v) => v.name.toLowerCase() === q);
			const spaceGroup = {
				name: 'Spaces',
				entries: spaces.sort((a, b) => Number(b === exactSpace) - Number(a === exactSpace)).slice(0, 5)
					.map((space) => ({ id: space.id, label: space.name, space, detail: space.id.slice(2), run: () => onview(space.id) }))
			};
			if (exactSpace) out.unshift(spaceGroup);
			else out.push(spaceGroup);
			const current = page.params.key && $issues[page.params.key];
			const planning = current ? planningOf(current) : $visiblePlanning;
			for (const kind of ['goal', 'project'] as const) {
				const matches = planning.filter(p => p.kind === kind && (p.label.toLowerCase().includes(q) || p.key?.toLowerCase().includes(q)));
				out.push({
					name: kind === 'goal' ? 'Goals' : 'Projects',
					entries: matches.slice(0, 5).map(p => ({
						id: p.id, label: p.label, detail: p.key, Icon: kind === 'goal' ? GoalIcon : ProjectMark,
						run: () => void openPlanning(p)
					}))
				});
			}
			const shared = remote?.filters.filter((f) => !$filters.some((v) => v.id === f.id)) ?? [];
			out.push(
				{ name: 'Views', entries: [...match($filters).map((v) => view(v, PanelsTopLeft)), ...shared.map((v) => view(v, PanelsTopLeft, true))] },
				{ name: 'Boards', entries: match($boards).map((v) => view(v, Kanban)) },
				{ name: 'Releases', entries: match($releases).map((v) => view(v, Rocket)) },
				{ name: 'Navigation', entries: match(destinations).map((v) => view(v, icons[v.id])) }
			);
		}
		out.push({
			name: 'Actions',
			entries: actions.filter((a) => a.label.toLowerCase().includes(q)).map((a) => ({ ...a, Icon: icons[a.id] ?? Command }))
		});
		return out.filter((g) => g.entries.length);
	});

	const entries = $derived(groups.flatMap((g) => g.entries));
	const active = $derived(Math.max(0, entries.findIndex((e) => e.id === highlighted)));
	const selected = $derived(entries[active]);

	// Scroll after rendering so newly inserted results cannot push the selected row out of view.
	$effect(() => {
		if (!list) return;
		if (!active) list.scrollTop = 0;
		else list.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
	});

	let pointer: { x: number; y: number } | undefined;
	function point(event: PointerEvent, id: string) {
		if (event.pointerType !== 'mouse' || event.buttons) return;
		if (pointer?.x === event.clientX && pointer.y === event.clientY) return;
		pointer = { x: event.clientX, y: event.clientY };
		highlighted = id;
	}

	$effect(() => {
		dialog?.showModal();
	});

	function pick(e: Entry | undefined) {
		if (!e) return;
		onclose();
		e.run();
	}

	function fullSearch() {
		onclose();
		onsearch(term);
	}

	function resetSelection() {
		highlighted = '';
		// Wheel and touch scrolling can leave the first option selected but off screen.
		if (list) list.scrollTop = 0;
	}

	function keydown(e: KeyboardEvent) {
		if (e.isComposing) return;
		if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || (e.ctrlKey && (e.key === 'n' || e.key === 'p'))) {
			const by = e.key === 'ArrowDown' || e.key === 'n' ? 1 : -1;
			highlighted = entries[(active + by + entries.length) % Math.max(1, entries.length)]?.id ?? '';
		} else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) fullSearch();
		else if (e.key === 'Enter') pick(selected);
		else return;
		e.preventDefault();
	}
</script>

<!-- a modal <dialog>: Esc and the page's own keys stay out while it is open -->
<dialog
	bind:this={dialog}
	aria-label="Quick find"
	style="inset-inline: var(--safe-area-left) var(--action-inset-right); max-width: calc(100vw - var(--safe-area-left) - var(--action-inset-right) - 2rem)"
	class="mx-auto mt-[12vh] max-h-[min(32rem,76vh)] max-md:mt-[var(--action-inset-top)] max-md:max-h-[45vh] w-160 flex-col overflow-hidden rounded-xl border bg-card p-0 open:flex text-text shadow-2xl backdrop:bg-black/30"
	onclose={onclose}
	onclick={(e) => e.target === dialog && dialog?.close()}
>
	<label class="flex h-12 shrink-0 items-center gap-2.5 border-b px-4">
		<Command class="size-icon shrink-0 text-text-faint" />
		<!-- svelte-ignore a11y_autofocus -->
		<input class="h-full min-w-0 flex-1 bg-transparent text-ui outline-none placeholder:text-text-faint" aria-label="Quick find" placeholder="Search issues, views, actions…"
			aria-controls={listId} aria-activedescendant={selected ? `${listId}-${selected.id}` : undefined} aria-autocomplete="list"
			autofocus bind:value={query} oninput={resetSelection} onkeydown={keydown} />
	</label>
	{#if $offline}<div role="status" class="border-b px-4 py-1 text-small text-text-muted">Offline · Showing cached results</div>{/if}
	<div bind:this={list} id={listId} class="min-h-0 overflow-y-auto overscroll-contain p-1.5 [--inset:0.375rem] [--outer:var(--radius-xl)]" role="listbox" aria-label="Quick find results">
		{#each groups as group (group.name)}
			<div role="group" aria-label={group.name}>
				<h2 class="px-2 pt-2 pb-1 text-tiny font-medium text-text-faint">{group.name}</h2>
				{#each group.entries as e (e.id)}
					<button
						class="flex h-9 w-full min-w-0 items-center gap-2.5 rounded-inner px-2 text-left max-md:h-11 {e === selected ? 'bg-hover' : ''}"
						role="option"
						id="{listId}-{e.id}"
						aria-selected={e === selected}
						tabindex="-1"
						onpointermove={(event) => point(event, e.id)}
						onmousedown={(event) => event.preventDefault()}
						onclick={() => pick(e)}
					>
						{#if e.issue}
							<StatusIcon cat={e.issue.status.cat} name={e.issue.status.name} />
							<span class="w-20 max-w-[32%] shrink-0 truncate text-text-muted tabular-nums">{e.issue.key}</span>
							<JiraIcon url={e.issue.typeIcon} title={e.issue.type} />
						{:else if e.space}
							<span class="grid size-icon shrink-0 place-items-center"><ProjectIcon name={e.space.name} avatar={e.space.avatar} /></span>
						{:else if e.Icon}
							<e.Icon class="size-icon shrink-0 text-text-muted" />
						{/if}
						<span class="min-w-0 flex-1 truncate">{e.label}</span>
						{#if e.issue?.assignee}<span aria-hidden="true"><Avatar user={e.issue.assignee} /></span>{/if}
						{#if e.detail}<span class="max-w-[35%] shrink-0 truncate text-small text-text-muted">{e.detail}</span>{/if}
						{#if e.hint}<kbd class="rounded border px-1.5 font-sans text-tiny text-text-faint pointer-coarse:hidden">{e.hint}</kbd>{/if}
					</button>
				{/each}
			</div>
		{:else}
			<p class="px-2 py-3 text-text-faint">{searching && !remote ? 'Searching Jira…' : 'No results'}</p>
		{/each}
	</div>
	<button class="flex min-h-11 shrink-0 items-center gap-2 border-t px-4 text-left text-text-muted hover:bg-hover hover:text-text" aria-label="Search Jira" onclick={fullSearch}>
		<Search class="size-icon-sm shrink-0" />
		<span class="min-w-0 flex-1 truncate">Search Jira{term ? ` for “${term}”` : ''}</span>
		<kbd class="font-sans text-tiny text-text-faint pointer-coarse:hidden">⌘↵</kbd>
	</button>
</dialog>
