<script lang="ts">
	// The Releases page: every release of the user's projects on a row, with when it is due and how much of it is done;
	// the ones to come first, then the last ones out. A row opens the release as a view of its issues.
	import { onMount } from 'svelte';
	import Rocket from '@lucide/svelte/icons/rocket';
	import type { View } from '#lib/shared/jira/api.ts';
	import { day } from '#lib/shared/helpers/ui.ts';
	import { findReleases, listed, lists, overdue, projects, releaseLine, releases, sync } from '#lib/modules/views/model/index.ts';
	import { issues } from '#lib/modules/issue/model/index.ts';

	let { onpick }: { onpick: (id: string) => void } = $props();

	// the page asks again (once a minute at most), then for each release's issues, one after another and as rarely as
	// a board's: how much of it is done
	onMount(async () => {
		await findReleases(projects.get().map((p) => p.id.slice(2)), 60_000);
		for (const r of releases.get()) await sync(r, false, 600_000, true);
	});

	const coming = $derived($releases.filter((r) => !r.release!.released));
	const out = $derived($releases.filter((r) => r.release!.released));
	// versions are named alike from project to project ("1.0"): with several projects each says whose it is
	const several = $derived(new Set($releases.map((r) => r.release!.project)).size > 1);
	const d = (date: string) => day(`${date}T00:00`);
	const dates = (v: View) => {
		const { start, date } = v.release!;
		return date ? `${start ? `${d(start)} → ` : ''}${d(date)}` : start ? `from ${d(start)}` : 'No date';
	};
</script>

{#snippet row(v: View)}
	{@const all = listed($issues, $lists, v.id)}
	{@const done = all.filter((i) => i.status.cat === 'done').length}
	<button class="flex h-row w-full shrink-0 items-center gap-3 rounded-md px-2.5 text-left hover:bg-hover" title={releaseLine(v, all)} onclick={() => onpick(v.id)}>
		<Rocket class="size-icon shrink-0 {v.release!.released ? 'text-text-faint' : 'text-text-muted'}" />
		<span class="min-w-0 flex-1 truncate {v.release!.released ? 'text-text-muted' : 'text-text'}">{v.name}</span>
		{#if several}<span class="shrink-0 text-small text-text-faint">{v.release!.project}</span>{/if}
		<!-- how much of it is done, once its issues are synced -->
		{#if all.length}
			<span class="h-1 w-16 shrink-0 overflow-hidden rounded-full bg-hover max-sm:hidden" aria-hidden="true"><span class="block h-full bg-accent" style:width="{(done / all.length) * 100}%"></span></span>
			<span class="w-12 shrink-0 text-right text-small text-text-faint tabular-nums" aria-label="{done} of {all.length} done">{done}/{all.length}</span>
		{/if}
		<!-- red once its day has passed -->
		<span class="w-32 shrink-0 text-right text-small whitespace-nowrap tabular-nums max-sm:w-auto {overdue(v) ? 'text-danger' : 'text-text-faint'}">{dates(v)}</span>
	</button>
{/snippet}

<div class="flex flex-1 flex-col overflow-y-auto px-1.5 pb-[calc(0.75rem+var(--page-bottom)+var(--tab-bar))]">
	{#if !$releases.length}
		<p class="p-4 text-text-faint">No releases in your spaces.</p>
	{/if}
	{#if coming.length}
		<h2 class="px-2.5 pt-3 pb-1 text-small font-medium text-text-faint">To come</h2>
		{#each coming as v (v.id)}{@render row(v)}{/each}
	{/if}
	{#if out.length}
		<h2 class="px-2.5 pt-4 pb-1 text-small font-medium text-text-faint">Released</h2>
		{#each out as v (v.id)}{@render row(v)}{/each}
	{/if}
</div>
