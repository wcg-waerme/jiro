<script lang="ts">
	import Boxes from '@lucide/svelte/icons/boxes';
	import { features } from '#lib/modules/session/model/index.ts';
	import { openAssets } from '#lib/modules/views/model/assets.model.ts';
	import type { Issue } from '#lib/shared/jira/api.ts';
	import { assetsOf } from '#lib/shared/jira/assets.ts';

	let { issue }: { issue: Issue } = $props();
	const links = $derived($features.assets ? assetsOf(issue) : []);
</script>

{#if links.length}
	<div class="flex flex-wrap gap-1.5" role="group" aria-label="Linked assets">
		{#each links as link (link.workspaceId + ':' + link.id)}
			<button class="flex min-h-control items-center gap-1.5 rounded-md border px-2 text-small hover:bg-hover pointer-coarse:min-h-11"
				aria-haspopup="dialog" onclick={() => openAssets(link)}>
				<Boxes class="size-icon-sm text-text-muted" />Asset #{link.id}
			</button>
		{/each}
	</div>
{/if}
