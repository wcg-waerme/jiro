<script lang="ts">
	import type { Asset } from '#lib/shared/jira/assets.ts';
	import DirectoryList from '../library/directory-list.svelte';

	let { onpick, disabled }: { onpick: (asset: Asset) => void; disabled?: boolean } = $props();
</script>

<DirectoryList kind="objects" {disabled} onpick={entry => { if ('label' in entry) onpick(entry); }} compact />
