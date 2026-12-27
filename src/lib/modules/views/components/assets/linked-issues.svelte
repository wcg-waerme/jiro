<script lang="ts">
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import Ticket from '@lucide/svelte/icons/ticket';
	import { features, me, offline, postProduct, revalidate } from '#lib/modules/session/model/index.ts';
	import { assetReader } from '#lib/modules/views/model/assets.model.ts';
	import type { Asset, AssetIssues } from '#lib/shared/jira/assets.ts';

	let { item, open, ondenied }: { ondenied: (status: number) => void; item: Asset; open: (key: string) => void } = $props();
	const reader = assetReader();
	let expanded = $state(false);
	let result = $state.raw<AssetIssues>();
	let problem = $state('');
	let retry = $state(0);
	const available = $derived($me?.oauth && $features.assets && !$offline && reader.current());

	$effect(() => {
		retry;
		result = undefined;
		problem = '';
		const session = $me?.sessionId;
		if (!expanded || !available || !session) return;
		const anchor = item;
		const controller = new AbortController();
		const current = () => !controller.signal.aborted && expanded && anchor === item && reader.current() && !offline.get();
		const input = { tickets: anchor.id, workspaceId: anchor.workspaceId };
		postProduct('assets', session, input, controller.signal).then(async response => {
			if (!current()) return;
			if (response.status === 401) void revalidate(true);
			if (!response.ok) throw response.status;
			const rows: AssetIssues = await response.json();
			if (current()) result = rows;
		}).catch(status => {
			if (!current()) return;
			if ([401, 403, 404, 428].includes(status)) ondenied(status);
			problem = status === 429 ? 'Too many requests. Try again later.' : 'Linked issues unavailable.';
		});
		return () => controller.abort();
	});
</script>

{#if available}
	<section class="my-2 min-w-0 border-b pb-2" aria-label="Linked issues">
		<button class="flex min-h-row w-full items-center gap-2 rounded-md px-2 text-left font-medium hover:bg-hover pointer-coarse:min-h-11"
			aria-expanded={expanded} onclick={() => expanded = !expanded}>
			<Ticket class="size-icon text-text-muted" />Linked issues
			<ChevronRight class="size-icon-sm text-text-muted {expanded ? 'rotate-90' : ''}" />
		</button>
		{#if expanded}
			{#if problem}
				<p class="px-2 text-small text-text-muted" role="alert">
					{problem}
					<button class="min-h-control px-2 text-link hover:underline pointer-coarse:min-h-11" onclick={() => retry++}>Retry</button>
				</p>
			{:else if !result}
				<p class="px-2 text-small text-text-muted" role="status">Loading linked issues…</p>
			{:else}
				<div class="max-h-64 overflow-y-auto">
					{#each result.issues as issue (issue.key)}
						<button class="flex min-h-row w-full items-center gap-2 rounded-md px-2 text-left hover:bg-hover pointer-coarse:min-h-11"
							title={issue.summary} onclick={() => { if (reader.current()) open(issue.key); }}>
							<span class="max-w-[35%] truncate text-small text-text-muted">{issue.key}</span>
							<span class="min-w-0 flex-1 truncate">{issue.summary}</span>
						</button>
					{:else}
						<p class="px-2 text-small text-text-muted">No visible linked issues</p>
					{/each}
				</div>
				{#if result.partial}
					<p class="px-2 text-small text-text-muted" role="status">Only some links could be checked.</p>
				{/if}
			{/if}
		{/if}
	</section>
{/if}
