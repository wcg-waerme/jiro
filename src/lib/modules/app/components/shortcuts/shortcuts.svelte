<script lang="ts">
	// ?: every key the page answers to (issues.svelte's keydown), in one modal
	let { onclose }: { onclose: () => void } = $props();

	const KEYS: Array<[string, Array<[string, string]>]> = [
		[
			'Anywhere',
			[
				['⌘ K', 'Quick find'],
				['C', 'New issue'],
				['⌘ Z', 'Undo the last change'],
				['/', 'Find in view'],
				['G L · G B · G I · G T', 'List · board · insights · timeline (1 – 4)'],
				['?', 'This list']
			]
		],
		[
			'In a list',
			[
				['J · K or ↓ · ↑', 'Move the highlight'],
				['Enter', 'Open'],
				['Space', 'Quick look'],
				['S · A · P · L', 'Status · assignee · priority · labels of selected issues or the highlighted row'],
				['X', 'Select or deselect the hovered or highlighted row'],
				['⇧ F10', 'Open the row menu'],
				['⌘-click · ⇧-click', 'Select one issue · select a range'],
				['Esc', 'Deselect all or close']
			]
		],
		[
			'On an issue',
			[
				['S', 'Status'],
				['A · P · L', 'Assignee · priority · labels'],
				['T', 'Log time'],
				['W', 'Watch'],
				['⌘ .', 'Copy link'],
				['O', 'Open in Jira'],
				['Esc', 'Back to the list']
			]
		]
	];

	let dialog = $state<HTMLDialogElement>();
	$effect(() => dialog?.showModal());
</script>

<dialog
	bind:this={dialog}
	class="m-auto max-h-[min(36rem,85vh)] w-120 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-xl border bg-card p-5 text-text shadow-2xl backdrop:bg-black/30"
	aria-label="Keyboard shortcuts"
	{onclose}
	onclick={(e) => e.target === dialog && dialog?.close()}
>
	<h2 class="mb-4 text-title font-medium">Keyboard shortcuts</h2>
	{#each KEYS as [section, keys] (section)}
		<h3 class="mt-4 mb-1 text-small font-medium text-text-muted first:mt-0">{section}</h3>
		<dl class="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4">
			{#each keys as [k, what] (k + what)}
				<dt class="flex min-h-row items-center text-text">{what}</dt>
				<dd class="flex min-h-row items-center justify-end gap-1 text-small text-text-muted">
					{#each k.split(' ') as part, n (n)}{#if part === '·'}<span class="text-text-faint">or</span>{:else}<kbd class="rounded border bg-surface px-1.5 font-sans">{part}</kbd>{/if}{/each}
				</dd>
			{/each}
		</dl>
	{/each}
</dialog>
