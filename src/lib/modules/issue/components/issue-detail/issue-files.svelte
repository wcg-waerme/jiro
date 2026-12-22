<script lang="ts">
	import ChevronLeft from '@lucide/svelte/icons/chevron-left';
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import Download from '@lucide/svelte/icons/download';
	import ImageOff from '@lucide/svelte/icons/image-off';
	import Paperclip from '@lucide/svelte/icons/paperclip';
	import FileIcon from '@lucide/svelte/icons/file';
	import Film from '@lucide/svelte/icons/film';
	import X from '@lucide/svelte/icons/x';
	import { fileUrl } from '#lib/shared/components/editor/schema.ts';
	import { rest, type Attachment, type Issue } from '#lib/shared/jira/api.ts';
	import { detach } from '#lib/modules/issue/model/index.ts';
	import { me } from '#lib/modules/session/model/index.ts';
	import { ago } from '#lib/shared/helpers/ui.ts';

	let { issue, onerror, addFiles, attaching, ordinary }: {
		issue: Issue;
		onerror: (e: unknown) => void;
		addFiles: (files: File[]) => void;
		attaching: boolean;
		ordinary: boolean;
	} = $props();
	const site = $derived($me?.site ?? '');
	const rich = $derived($me?.kind === 'cloud');
	// Cloud's files through the proxy; Server/DC's only open with the browser signed in to Jira
	const url = (a: Attachment) => (rich ? fileUrl(a) : `${site}/secure/attachment/${a.id}/${encodeURIComponent(a.name)}`);
	const size = (n: number) => (n < 1e6 ? `${Math.max(1, Math.round(n / 1e3))} KB` : `${(n / 1e6).toFixed(1)} MB`);

	const loaded = $derived(issue.description !== undefined);
	let fileInput = $state<HTMLInputElement>();
	// the files' slider: its arrows show on hover, each only while there is more that way
	let slider = $state<HTMLElement>();
	let failedThumbnails = $state<Record<string, boolean>>({});
	let more = $state({ back: false, on: false });
	const edges = () => slider && (more = { back: slider.scrollLeft > 1, on: slider.scrollLeft + slider.clientWidth < slider.scrollWidth - 1 });
	const slide = (dir: 1 | -1) => slider?.scrollBy({ left: dir * slider.clientWidth, behavior: 'smooth' });
</script>

{#if loaded && rich && ordinary}
	<input bind:this={fileInput} type="file" multiple hidden aria-label="Issue attachments"
		onchange={(e) => {
			const files = [...(e.currentTarget.files ?? [])];
			e.currentTarget.value = '';
			addFiles(files);
		}}
	/>
	<button class="-ml-1.5 flex min-h-control items-center gap-1.5 self-start rounded-md px-1.5 text-small text-text-muted hover:bg-hover hover:text-text pointer-coarse:min-h-11 pointer-coarse:min-w-11 group-has-[[contenteditable=true]:focus,[aria-label=Formatting]:focus-within,[aria-label=Formatting].flex]/description:hidden"
		aria-label="Attach to issue" title="Attach to issue" disabled={attaching} onclick={() => fileInput?.click()}>
		<Paperclip class="size-icon-sm" />{#if attaching}Attaching…{/if}
	</button>
{/if}
{#if issue.attachments?.length}
	<!-- Jira's pages of files as a slider: two rows of columns that snap; few files stretch to the width, many
	     scroll. Padded so a card's delete button isn't clipped. -->
	<div class="group/files relative" role="group" aria-label="Files" onpointerenter={edges}>
	<div
		bind:this={slider}
		onscroll={edges}
		class="-m-1.5 mt-0.5 grid scroll-px-1.5 auto-cols-[minmax(min(100%,16rem),1fr)] grid-flow-col snap-x snap-mandatory gap-2 overflow-x-auto overscroll-x-contain p-1.5 [scrollbar-width:thin]"
		class:grid-rows-2={issue.attachments.length > 3}
	>
		{#each issue.attachments as a (a.id)}
			{@const image = rich && a.mime.startsWith('image/')}
			<div class="group/file flex h-12 min-w-0 snap-start items-center rounded-md border bg-card">
				<a class="flex h-full min-w-0 flex-1 items-center gap-2 overflow-hidden rounded-md hover:bg-hover" href={url(a)} target="_blank" rel="noreferrer" title={a.name} data-image={image ? a.name : undefined}>
					{#if image && !failedThumbnails[a.id]}
						<img class="h-full w-12 shrink-0 rounded-l-md border-r object-cover" src={rest(`api/3/attachment/thumbnail/${encodeURIComponent(a.id)}${rich ? '?fallbackToDefault=false' : ''}`)} alt="" loading="lazy"
							onerror={(e) => {
								const el = e.currentTarget as HTMLImageElement;
								if (el.getAttribute('src') !== url(a)) el.setAttribute('src', url(a));
								else failedThumbnails[a.id] = true;
							}} />
					{:else}
						<span class="grid h-full w-12 shrink-0 place-items-center border-r text-text-faint">
							{#if image}<ImageOff class="size-icon" />{:else if a.mime.startsWith('video/')}<Film class="size-icon" />{:else}<FileIcon class="size-icon" />{/if}
						</span>
					{/if}
					<span class="flex min-w-0 flex-col">
						<span class="truncate text-text">{a.name}</span>
						<span class="truncate text-small text-text-muted">{image && failedThumbnails[a.id] ? 'Open image' : `${size(a.size)} · ${ago(a.created)}`}</span>
					</span>
				</a>
				{#if rich}
					<a class="grid size-control shrink-0 place-items-center rounded-md text-text-muted hover:bg-hover hover:text-text pointer-coarse:size-11" href={url(a)} download={a.name} aria-label="Download {a.name}" title="Download {a.name}"><Download class="size-icon-sm" /></a>
				{/if}
				<button class="grid size-control shrink-0 place-items-center rounded-md text-text-faint opacity-0 hover:bg-hover pointer-coarse:size-11 group-hover/file:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100 hover:text-danger"
					aria-label="Delete {a.name}" title="Delete file"
					onclick={() => confirm(`Delete ${a.name} from ${issue.key}? This also affects descriptions and comments using the file.`) && detach(issue.key, a.id).catch(onerror)}><X class="size-icon-sm" /></button>
			</div>
		{/each}
	</div>
	{#each [[-1, more.back, ChevronLeft, 'Previous files', '-left-3'], [1, more.on, ChevronRight, 'Next files', '-right-3']] as const as [dir, shown, Icon, label, side] (dir)}
		{#if shown}
			<button
				class="absolute top-1/2 {side} z-[2] grid size-7 -translate-y-1/2 place-items-center rounded-full border bg-card text-text-muted opacity-0 shadow-sm group-hover/files:opacity-100 focus-visible:opacity-100 pointer-coarse:hidden hover:text-text"
				aria-label={label}
				title={label}
				onclick={() => slide(dir)}><Icon class="size-icon-sm" /></button
			>
		{/if}
	{/each}
	</div>
{/if}
