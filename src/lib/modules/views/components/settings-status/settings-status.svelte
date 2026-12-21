<script lang="ts">
	import { me } from '#lib/modules/session/model/index.ts';
	import { retrySettings, settingsStatus } from '#lib/modules/views/model/index.ts';

	let { saved = 'Changes sync with this Jira Cloud account on this site.' }: { saved?: string } = $props();
</script>

{#if $me?.kind === 'cloud'}
	{#if $settingsStatus.failure}
		<div class="flex items-center gap-2 text-small text-danger" role="alert">
			<span class="flex-1">{$settingsStatus.failure.saving ? 'Changes are only in this tab.' : 'Settings unavailable.'} {$settingsStatus.failure.error}</span>
			<button class="min-h-control rounded-md border px-2 text-text hover:bg-hover pointer-coarse:min-h-11" onclick={retrySettings}>Retry</button>
		</div>
	{:else}
		<p class="text-small text-text-muted" role="status">{$settingsStatus.saving ? 'Saving to Jira Cloud…' : $settingsStatus.busy ? 'Loading settings…' : saved}</p>
	{/if}
{/if}
