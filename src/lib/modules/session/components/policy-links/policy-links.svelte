<script lang="ts">
	import { policyDocuments } from '#lib/shared/cache-policy.ts';

	const link = 'inline-flex min-h-control items-center text-link hover:underline pointer-coarse:min-h-11';
</script>

{#if $policyDocuments.privacy || $policyDocuments.terms}
	<div class="flex flex-wrap justify-center gap-x-4 border-t pt-1 text-small">
		{#if $policyDocuments.privacy}
			<a class={link} href={$policyDocuments.privacy} target="_blank" rel="noopener noreferrer">Privacy notice</a>
		{/if}
		{#if $policyDocuments.terms}
			<a class={link} href={$policyDocuments.terms} target="_blank" rel="noopener noreferrer">Terms of use</a>
		{/if}
	</div>
{/if}
