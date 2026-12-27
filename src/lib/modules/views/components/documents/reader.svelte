<script lang="ts">
	import { html } from '#lib/shared/components/editor/index.ts';
	import { confluencePageId, type DocumentDetail } from '#lib/shared/jira/confluence.ts';

	let { doc, site, openPage }: {
		doc: DocumentDetail;
		site?: string;
		openPage?: (id: string) => void;
	} = $props();

	// Keep browser shortcuts and external links intact. A regular document link
	// uses the surrounding directory, which rechecks access to the target.
	function followLinks(node: HTMLFieldSetElement) {
		function click(event: MouseEvent) {
			if (!openPage || !site || event.defaultPrevented || event.button || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
			const link = event.target instanceof Element && event.target.closest('a');
			const id = link && confluencePageId(new URL(link.href), site);
			if (!id) return;
			event.preventDefault();
			openPage(id);
		}
		node.addEventListener('click', click);
		return { destroy: () => node.removeEventListener('click', click) };
	}
</script>

{#if doc.partial}
	<p class="mb-4 rounded-md bg-card px-3 py-2 text-small text-text-muted">Some content is only visible in the original document.</p>
{/if}
{#if doc.body.content?.length}
	<!-- Only server-selected blocks go through the same escaped renderer as Jira comments. -->
	<fieldset disabled use:followLinks class="tiptap min-w-0 overflow-x-auto leading-relaxed [&_label]:cursor-default">
		{@html html(doc.body)}
	</fieldset>
{:else if !doc.partial}
	<p class="text-ui text-text-muted">This document is empty.</p>
{/if}
