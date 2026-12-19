<script lang="ts" module>
	export type Action = { id: string; label: string; hint?: string; run: () => void };
</script>

<script lang="ts">
	import Search from '@lucide/svelte/icons/search';
	import Command from '@lucide/svelte/icons/command';
	import { FIELDS, normalize, search, type Issue, type View } from '#lib/shared/jira/api.ts';
	import { boards, filters, findFilters, openFilter, projects, releases, views } from '#lib/modules/views/model/index.ts';
	import { issues } from '#lib/modules/issue/model/index.ts';
	import { me, offline } from '#lib/modules/session/model/index.ts';
	import { JiraIcon } from '#lib/shared/components/jira-icon/index.ts';
	import { StatusIcon } from '#lib/modules/issue/components/status-icon/index.ts';

	let { actions, recent = [], onissue, onview, onsearch, onclose }: { actions: Action[]; /** Keys opened lately, the latest first: what an empty query offers first. */ recent?: string[]; onissue: (key: string) => void; onview: (id: string) => void; onsearch: (query: string) => void; onclose: () => void } = $props();

	type Entry = { section: string; id: string; label: string; hint?: string; issue?: Issue; run: () => void };

	let dialog = $state<HTMLDialogElement>();
	let query = $state('');
	let highlighted = $state('');
	// Jira's answer for the query it was asked: the cache answers at once, Jira adds what the cache doesn't have
	let remote = $state<{ q: string; issues: Issue[]; filters: View[] }>({ q: '', issues: [], filters: [] });

	const KEY = /^[a-z][a-z0-9_]*-\d+$/i;
	const local = $derived.by(() => {
		const q = query.trim().toLowerCase();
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
		const q = query.trim();
		if (q.length < 2 || !$me) return;
		const kind = $me.kind;
		const t = setTimeout(async () => {
			const text = `text ~ "${q.replace(/["\\]/g, '\\$&')}*"`;
			// a key that doesn't exist makes Jira refuse the whole query: asked on its own
			const asks = [KEY.test(q) ? search(kind, `key = ${q.toUpperCase()}`, FIELDS, 1) : Promise.resolve([]), search(kind, `${text} ORDER BY updated DESC`, FIELDS, 20)];
			const [found, f] = await Promise.all([
				Promise.allSettled(asks).then((all) => all.flatMap((r) => (r.status === 'fulfilled' ? r.value : [])).map(normalize)),
				findFilters(q).catch(() => [])
			]);
			if (query.trim() === q) remote = { q, issues: found, filters: f };
		}, 250);
		return () => clearTimeout(t);
	});

	const entries = $derived.by((): Entry[] => {
		const q = query.trim().toLowerCase();
		const commands: Entry[] = actions.filter((a) => !q || a.label.toLowerCase().includes(q)).map((a) => ({ section: 'Actions', ...a }));
		const out: Entry[] = [];
		// Exact keys must win over commands like “Copy link to DEMO-1”, even if the answer came from Jira.
		const more = remote.q === query.trim() ? remote.issues : [];
		const exact = KEY.test(q) && ($issues[q.toUpperCase()] ?? more.find((i) => i.key.toLowerCase() === q));
		const seen = new Set<string>();
		const add = (i: Issue) => {
			if (seen.has(i.key)) return;
			seen.add(i.key);
			out.push({ section: q ? 'Issues' : 'Recent', id: i.key, label: i.summary, issue: i, run: () => onissue(i.key) });
		};
		if (exact) add(exact);
		for (const i of local) add(i);
		out.push(...commands);
		if (q)
			for (const v of [...$views, ...$boards, ...$releases, ...$projects].filter((v: View) => v.name.toLowerCase().includes(q)).slice(0, 5))
				out.push({ section: 'Views', id: `v:${v.id}`, label: v.name, run: () => onview(v.id) });
		// Shared filters open without changing the user's Jira favorites.
		if (remote.q === query.trim())
			for (const v of remote.filters.filter((f) => !$filters.some((x) => x.id === f.id)))
				out.push({ section: 'Shared views', id: `jf:${v.id}`, label: v.name, run: () => (openFilter(v), onview(v.id)) });
		for (const i of more) add(i);
		return out;
	});

	$effect(() => {
		dialog?.showModal();
	});

	const active = $derived(Math.max(0, entries.findIndex((e) => e.id === highlighted)));

	function pick(e: Entry | undefined) {
		if (!e) return;
		onclose();
		e.run();
	}

	function fullSearch() {
		onclose();
		onsearch(query.trim());
	}

	function keydown(e: KeyboardEvent) {
		if (e.isComposing) return;
		if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || (e.ctrlKey && (e.key === 'n' || e.key === 'p'))) {
			const by = e.key === 'ArrowDown' || e.key === 'n' ? 1 : -1;
			highlighted = entries[(active + by + entries.length) % Math.max(1, entries.length)]?.id ?? '';
			dialog?.querySelector(`[data-entry="${active}"]`)?.scrollIntoView({ block: 'nearest' });
		} else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) fullSearch();
		else if (e.key === 'Enter') pick(entries[active]);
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
		<input class="h-full min-w-0 flex-1 bg-transparent text-ui outline-none placeholder:text-text-faint" aria-label="Quick find" placeholder="Search issues, views, actions…" autofocus bind:value={query} oninput={() => (highlighted = '')} onkeydown={keydown} />
	</label>
	{#if $offline}<div role="status" class="border-b px-4 py-1 text-small text-text-muted">Offline · Showing cached results</div>{/if}
	<div class="flex min-h-0 flex-col overflow-y-auto p-1.5 [--inset:0.375rem] [--outer:var(--radius-xl)]" role="listbox">
		{#each entries as e, n (e.id)}
			{#if n === 0 || entries[n - 1].section !== e.section}
				<div class="px-2 pt-2 pb-1 text-tiny font-medium text-text-faint">{e.section}</div>
			{/if}
			<button
				class="flex h-9 min-w-0 shrink-0 items-center gap-2.5 rounded-inner px-2 text-left max-md:h-11 {n === active ? 'bg-hover' : ''}"
				role="option"
				aria-selected={n === active}
				tabindex="-1"
				data-entry={n}
				onpointermove={() => (highlighted = e.id)}
				onclick={() => pick(e)}
			>
				{#if e.issue}
					<StatusIcon cat={e.issue.status.cat} name={e.issue.status.name} />
					<span class="w-20 shrink-0 truncate text-text-muted tabular-nums">{e.issue.key}</span>
					<JiraIcon url={e.issue.typeIcon} title={e.issue.type} />
				{/if}
				<span class="min-w-0 flex-1 truncate">{e.label}</span>
				{#if e.hint}<kbd class="rounded border px-1.5 font-sans text-tiny text-text-faint pointer-coarse:hidden">{e.hint}</kbd>{/if}
			</button>
		{:else}
			<p class="px-2 py-3 text-text-faint">{query.trim().length >= 2 && remote.q !== query.trim() ? 'Searching Jira…' : 'No results'}</p>
		{/each}
	</div>
	<button class="flex min-h-11 shrink-0 items-center gap-2 border-t px-4 text-left text-text-muted hover:bg-hover hover:text-text" aria-label="Search Jira" onclick={fullSearch}>
		<Search class="size-icon-sm shrink-0" />
		<span class="min-w-0 flex-1 truncate">Search Jira{query.trim() ? ` for “` + query.trim() + `”` : ''}</span>
		<kbd class="font-sans text-tiny text-text-faint pointer-coarse:hidden">⌘↵</kbd>
	</button>
</dialog>
