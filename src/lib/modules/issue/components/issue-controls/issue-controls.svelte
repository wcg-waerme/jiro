<script lang="ts">
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import ChevronUp from '@lucide/svelte/icons/chevron-up';
	import Eye from '@lucide/svelte/icons/eye';
	import EyeOff from '@lucide/svelte/icons/eye-off';
	import Maximize2 from '@lucide/svelte/icons/maximize-2';
	import type { Issue } from '#lib/shared/jira/api.ts';
	import { watch } from '#lib/modules/issue/model/index.ts';

	let { issue, nav, onopen, onerror, side = false, shortHeader = false }: {
		issue: Issue;
		nav?: { index: number; total: number; prev?: () => void; next?: () => void };
		onopen?: (key: string) => void;
		onerror: (e: unknown) => void;
		side?: boolean;
		shortHeader?: boolean;
	} = $props();
</script>

{#if nav}
	{#if !side}<span class="text-small text-text-faint tabular-nums max-sm:hidden">{nav.index + 1} / {nav.total}</span>{/if}
	<button class="grid size-control place-items-center rounded-md hover:bg-hover hover:text-text disabled:opacity-40" aria-label="Previous issue" title="Previous (K)" disabled={!nav.prev} onclick={nav.prev}><ChevronUp class="size-icon" /></button>
	<button class="grid size-control place-items-center rounded-md hover:bg-hover hover:text-text disabled:opacity-40" aria-label="Next issue" title="Next (J)" disabled={!nav.next} onclick={nav.next}><ChevronDown class="size-icon" /></button>
{/if}
{#if onopen}
	<button class="grid size-control place-items-center rounded-md text-text-faint hover:bg-hover hover:text-text" aria-label="Open full" title="Open (Enter)" onclick={() => onopen(issue.key)}><Maximize2 class="size-3.5" /></button>
{/if}
{#if issue.watching !== undefined}
	<button
		class="flex h-control items-center gap-1 rounded-md px-1.5 text-small tabular-nums hover:bg-hover hover:text-text {issue.watching ? 'text-text' : 'text-text-faint'}"
		aria-pressed={issue.watching}
		aria-label={issue.watching ? 'Stop watching' : 'Watch'}
		title="{issue.watching ? 'Stop watching' : 'Watch'} (W)"
		onclick={() => watch(issue.key, !issue.watching).catch(onerror)}
	>
		{#if issue.watching}<Eye class="size-icon" />{:else}<EyeOff class="size-icon" />{/if}{#if issue.watchers && !shortHeader && !side}<span>{issue.watchers}</span>{/if}
	</button>
{/if}
