<script lang="ts">
	import { asking, type RequestAudience } from '#lib/modules/issue/model/index.ts';
	import { me } from '#lib/modules/session/model/index.ts';
	import { FieldForm } from '#lib/modules/issue/components/field-form/index.ts';

	let dialog = $state<HTMLDialogElement>();
	let form = $state<ReturnType<typeof FieldForm>>();
	let audience = $state<RequestAudience | ''>('');
	let messages = $state({ internal: '', public: '' });
	let error = $state('');

	$effect(() => {
		if (!$asking || !dialog) return;
		audience = '';
		messages = { internal: '', public: '' };
		error = '';
		dialog.showModal();
	});

	function submit(e: Event) {
		e.preventDefault();
		if (!form || !$asking || $asking.missing.length) return;
		const missing = form.missing();
		if (missing) {
			error = 'Complete ' + missing + ' to continue.';
			return;
		}
		if ($asking.canReply && audience) {
			if (!messages[audience].trim()) return;
			$asking.answer(form.body(), { audience, text: messages[audience] });
		} else $asking.answer(form.body());
	}
</script>

{#if $asking}
	{#key $asking}
		{@const question = $asking}
		<dialog
			bind:this={dialog}
			class="m-auto max-h-[90dvh] w-110 max-w-[calc(100vw-2rem)] overflow-auto rounded-xl border bg-surface p-0 text-text shadow-2xl backdrop:bg-black/30"
			aria-label="Move {question.key} to {question.to}"
			onclose={() => question === $asking && question.answer(null)}
		>
			<form class="flex flex-col" onsubmit={submit}>
				<header class="px-4 pt-3">
					<h2 class="font-medium">Move {question.key} to {question.to}</h2>
					{#if question.missing.length}
						<p role="alert" class="my-3 text-small">Complete this step in Jira. It requires {question.missing.join(', ')}.</p>
					{:else if question.fields.length}
						<p class="text-small text-text-muted">
							{question.shared ? 'Applies to all selected issues in this project with the same required choices.' : 'Required fields have an asterisk. Leave other fields blank to keep their values.'}
						</p>
					{/if}
				</header>
				{#if !question.missing.length}
					<FieldForm bind:this={form} fields={question.fields} prefix="move" class="px-4 py-3" />
					{#if question.canReply}
						<div class="flex flex-col gap-2 px-4 pb-3">
							<label class="text-small text-text-muted" for="move-notify">After the move</label>
							<select id="move-notify" bind:value={audience} class="min-h-control rounded-md border bg-card px-2 pointer-coarse:min-h-11">
								<option value="">No message</option>
								<option value="internal">Internal note</option>
								<option value="public">Reply to customer</option>
							</select>
							{#if audience}
								{#key audience}
									<textarea class="min-h-20 rounded-md border bg-card p-2" aria-label={audience === 'public' ? 'Customer reply' : 'Internal note'}
										bind:value={messages[audience]} required></textarea>
								{/key}
								<p class="text-small text-text-muted">{audience === 'public' ? 'Visible to customers.' : 'Hidden from customers.'} Sent separately after Jira confirms the move.</p>
							{/if}
						</div>
					{/if}
					{#if error}<p role="alert" class="px-4 pb-3 text-small text-danger">{error}</p>{/if}
				{/if}
				<footer class="flex flex-wrap items-center justify-end gap-2 border-t px-4 py-2.5">
					<a class="mr-auto text-small text-link hover:underline" href="{$me?.site}/browse/{question.key}" target="_blank" rel="noreferrer">Open in Jira</a>
					<button type="button" class="min-h-control rounded-md border px-3 hover:bg-hover pointer-coarse:min-h-11" onclick={() => dialog?.close()}>Cancel</button>
					{#if !question.missing.length}
						<button class="min-h-control rounded-md bg-accent px-3 text-on-accent hover:opacity-90 disabled:opacity-50 pointer-coarse:min-h-11"
							disabled={!!audience && !messages[audience].trim()}>
							{audience === 'public' ? 'Move and send reply' : audience ? 'Move and save note' : 'Move'}
						</button>
					{/if}
				</footer>
			</form>
		</dialog>
	{/key}
{/if}
