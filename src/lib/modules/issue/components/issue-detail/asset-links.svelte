<script lang="ts">
	import Boxes from '@lucide/svelte/icons/boxes';
	import Plus from '@lucide/svelte/icons/plus';
	import { features, offline } from '#lib/modules/session/model/index.ts';
	import { openAssets } from '#lib/modules/views/model/assets.model.ts';
	import type { Issue } from '#lib/shared/jira/api.ts';
	import { assetsOf, objectFieldIds } from '#lib/shared/jira/assets.ts';
	import ObjectFieldEditor from './object-field-editor.svelte';

	let { issue }: { issue: Issue } = $props();
	const links = $derived($features.assets ? assetsOf(issue) : []);
	const canCheck = $derived($features.assets && $features.issueWrites && objectFieldIds(issue).length > 0);
	let owner = $state<HTMLButtonElement>();

	$effect(() => {
		if (!canCheck || $offline) owner = undefined;
	});
</script>

{#if links.length || canCheck}
	<div class="flex flex-wrap gap-1.5" role="group" aria-label="Linked objects">
		{#each links as link (link.workspaceId + ':' + link.id)}
			<button class="flex min-h-control items-center gap-1.5 rounded-md border px-2 text-small hover:bg-hover pointer-coarse:min-h-11"
				onclick={() => openAssets(link)}>
				<Boxes class="size-icon-sm text-text-muted" />Object #{link.id}
			</button>
		{/each}
		{#if canCheck}
			<button class="flex min-h-control items-center gap-1.5 rounded-md px-2 text-small text-text-muted hover:bg-hover hover:text-text disabled:opacity-50 pointer-coarse:min-h-11"
				aria-haspopup="dialog" disabled={$offline} onclick={event => owner = event.currentTarget}>
				<Plus class="size-icon-sm" />{links.length ? 'Edit objects' : 'Link object'}
			</button>
		{/if}
	</div>
	{#if owner && canCheck && !$offline}
		<ObjectFieldEditor {issue} {owner} onclose={() => owner = undefined} />
	{/if}
{/if}
