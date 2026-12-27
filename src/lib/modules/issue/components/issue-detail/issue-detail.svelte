<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import MessageSquare from '@lucide/svelte/icons/message-square';
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';
	import Check from '@lucide/svelte/icons/check';
	import Link from '@lucide/svelte/icons/link';
	import Star from '@lucide/svelte/icons/star';
	import { canPin, favoriteIds, toggleIssueFavorite } from '#lib/modules/views/model/index.ts';
	import ChevronUp from '@lucide/svelte/icons/chevron-up';
	import ExternalLink from '@lucide/svelte/icons/external-link';
	import ListTree from '@lucide/svelte/icons/list-tree';
	import X from '@lucide/svelte/icons/x';
	import { mediaNode, toAdf, toPm, type Adf, type Pm } from '#lib/shared/jira/adf.ts';
	import { Editor } from '#lib/shared/components/editor/index.ts';
	import { wiki } from '#lib/shared/jira/wiki.ts';
	import { type Issue, type LinkType, type Ref } from '#lib/shared/jira/api.ts';
	import { attach, describe, findIssues, findPeople, linkedIssue, link, linkTypes, open, rename, unlink } from '#lib/modules/issue/model/index.ts';
	import { me } from '#lib/modules/session/model/index.ts';
	import { rem, type Box } from '#lib/shared/helpers/ui.ts';
	import { CreateIssue } from '#lib/modules/issue/components/create-issue/index.ts';
	import { ImageViewer } from '#lib/modules/issue/components/image-viewer/index.ts';
	import { Picker } from '#lib/shared/components/picker/index.ts';
	import { JiraIcon } from '#lib/shared/components/jira-icon/index.ts';
	import { ProjectIcon } from '#lib/shared/components/project-icon/index.ts';
	import { StatusIcon } from '#lib/modules/issue/components/status-icon/index.ts';
	import { WebLinks } from '#lib/modules/issue/components/web-links/index.ts';
	import { IssueControls } from '#lib/modules/issue/components/issue-controls/index.ts';
	import RelatedSection from './related-section.svelte';
	import PlanningLinks from './planning-links.svelte';
	import AssetLinks from './asset-links.svelte';
	import { projectKind, requestAccess, sameSession, type RequestAccess } from '#lib/modules/issue/model/index.ts';
	import IssueProperties, { propsWidth } from './issue-properties.svelte';
	import IssueFiles from './issue-files.svelte';
	import IssueActivity from './issue-activity.svelte';

	let {
		issue,
		full = false,
		side = false,
		nav,
		onclose,
		onopen,
		onstatus,
		onerror
	}: {
		issue: Issue;
		/** The main panel's issue (Esc goes back); else the quick look beside the list. */
		full?: boolean;
		side?: boolean;
		/** Where it is in the list, for J/K. */
		nav?: { index: number; total: number; prev?: () => void; next?: () => void };
		onclose: () => void;
		/** Opens another issue in full: a parent, subtask, link. */
		onopen: (key: string) => void;
		onstatus: (el: Element, issue: Issue) => void;
		onerror: (e: unknown) => void;
	} = $props();

	let width = $state(0);
	const compact = $derived(width < 48 * rem());
	const shortHeader = $derived(width < 38 * rem());
	const tightHeader = $derived(width < 23 * rem());
	const starred = $derived($favoriteIds.has('i-' + issue.key));
	let scroller: HTMLDivElement;
	let reply = $state<HTMLFormElement>();
	let showReplyLink = $state(false);

	// One editor across rotation, folding and keyboard changes. Keep the whole reply visible where it fits.
	function focusReply() {
		reply?.querySelector<HTMLElement>('[contenteditable=true], textarea')?.focus({ preventScroll: true });
	}
	$effect(() => {
		const form = reply;
		if (!form) return;
		const viewport = window.visualViewport;
		let frame = 0;
		function reveal() {
			cancelAnimationFrame(frame);
			frame = requestAnimationFrame(() => {
				const focused = document.activeElement;
				if (!form?.contains(focused)) return;
				const box = scroller.getBoundingClientRect();
				const top = Math.max(box.top, viewport?.offsetTop ?? 0);
				const bottom = Math.min(box.bottom, (viewport?.offsetTop ?? 0) + (viewport?.height ?? innerHeight));
				scroller.style.scrollPaddingBottom = scroller.style.paddingBottom = 'max(var(--page-bottom), ' + (box.bottom - bottom) + 'px)';
				const rect = form.getBoundingClientRect();
				if (rect.height > bottom - top) {
					const caret = getSelection()?.rangeCount ? getSelection()?.getRangeAt(0).getBoundingClientRect() : null;
					if (!caret?.height || !(focused instanceof HTMLElement && focused.isContentEditable)) return;
					if (caret.bottom > bottom || caret.top < top) scroller.scrollTop += caret.top - (bottom + top) / 2;
				} else if (rect.bottom > bottom) scroller.scrollTop += rect.bottom - bottom;
				else if (rect.top < top) scroller.scrollTop += rect.top - top;
			});
		}
		function clear() {
			if (!form?.matches(':focus-within')) scroller.style.scrollPaddingBottom = scroller.style.paddingBottom = '';
		}
		const visible = new IntersectionObserver(([entry]) => (showReplyLink = !entry.isIntersecting));
		visible.observe(form);
		const size = new ResizeObserver(reveal);
		size.observe(scroller);
		size.observe(form);
		form.addEventListener('focusin', reveal);
		form.addEventListener('focusout', clear);
		viewport?.addEventListener('resize', reveal);
		viewport?.addEventListener('scroll', reveal);
		return () => {
			cancelAnimationFrame(frame);
			visible.disconnect();
			size.disconnect();
			form.removeEventListener('focusin', reveal);
			form.removeEventListener('focusout', clear);
			viewport?.removeEventListener('resize', reveal);
			viewport?.removeEventListener('scroll', reveal);
			clear();
		};
	});

	const site = $derived($me?.site ?? '');
	// The key itself copies the issue number. The separate link button keeps its existing shortcut.
	let copied = $state<'key' | 'link'>();
	let copyTimer: ReturnType<typeof setTimeout>;
	onDestroy(() => clearTimeout(copyTimer));
	async function copy(kind: 'key' | 'link') {
		try {
			await navigator.clipboard.writeText(kind === 'key' ? issue.key : `${site}/browse/${issue.key}`);
			copied = kind;
			clearTimeout(copyTimer);
			copyTimer = setTimeout(() => (copied = undefined), 1500);
		} catch (e) {
			onerror(e);
		}
	}
	// Cloud's text is ADF, edited in Tiptap; Server/DC's is wiki markup, shown and typed as plain text
	const rich = $derived($me?.kind === 'cloud');
	const description = $derived(rich && issue.description !== undefined ? toPm(issue.description as Adf | null, issue.attachments, `${site}/browse/${issue.key}`) : null);
	const loaded = $derived(issue.description !== undefined);

	// an image clicked (an attachment, or one in the text or a comment): the issue's images in a viewer, from that one;
	// ⌘/Ctrl/Shift-click still opens it in a tab
	type Image = { src: string; name: string; thumbnail?: string };
	let viewing = $state<{ images: Image[]; index: number; from: DOMRect } | null>(null);
	const IMAGE = 'a.adf-image, a[data-image]';
	function look(e: MouseEvent) {
		const a = (e.target as Element).closest<HTMLAnchorElement>(IMAGE);
		if (!a || e.button || e.metaKey || e.ctrlKey || e.shiftKey) return;
		e.preventDefault();
		e.stopPropagation();
		const links = (e.currentTarget as Element).querySelectorAll<HTMLAnchorElement>(IMAGE);
		// The same file can appear in the description, attachment strip and several comments.
		const unique = new Map<string, Image>();
		for (const link of links) {
			if (!link.dataset.image && unique.has(link.href)) continue;
			const image = link.querySelector('img');
			unique.set(link.href, { src: link.href, name: link.dataset.image || image?.alt || '', thumbnail: link.dataset.image ? image?.src : undefined });
		}
		const images = [...unique.values()];
		viewing = { images, index: images.findIndex((i) => i.src === a.href), from: (a.querySelector('img') ?? a).getBoundingClientRect() };
	}

	const done = $derived(issue.subtasks?.filter((s) => s.status.cat === 'done').length ?? 0);
	// links by how they relate: "blocks", "is blocked by", "relates to"
	const links = $derived(Object.entries(Object.groupBy(issue.links ?? [], (l) => l.label)));

	// the composer starts with what was left in it, here or in another tab
	const account = me.get();
	const kind = $derived(projectKind(issue));
	let access = $state<RequestAccess | 'checking'>('checking');
	let retry = $state(0);
	const ordinary = $derived(kind === 'ordinary' || (kind === 'unknown' && access === 'ordinary'));
	function recoverAccess() {
		if (kind !== 'ordinary' && !document.hidden && navigator.onLine) retry++;
	}
	$effect(() => {
		retry;
		if (kind === 'ordinary' || !account) return;
		// Keep an active editor and its chosen audience mounted on return.
		// Every send rechecks current permissions independently.
		if (untrack(() => access) !== 'agent') access = 'checking';
		let active = true;
		requestAccess(untrack(() => issue), account).then((value) => {
			if (active && sameSession(account)) access = value;
		});
		return () => (active = false);
	});

	// a link added: which kind, from which side, then the issue
	type Side = { type: LinkType; outward: boolean };
	let linking = $state<{ anchor: Box; owner: Element; side?: Side } | null>(null);
	let sides = $state<Side[]>([]);
	let candidates = $state<Ref[]>([]);
	function addLink(e: MouseEvent) {
		const el = e.currentTarget as Element;
		if (linking?.owner === el) return void (linking = null);
		linking = { anchor: el.getBoundingClientRect(), owner: el };
		linkTypes().then((ts) => (sides = ts.flatMap((type) => [{ type, outward: true }, ...(type.inward === type.outward ? [] : [{ type, outward: false }])])), onerror);
		findIssues('', issue.key, (r) => (candidates = r));
	}
	const sideLabel = (s: Side) => (s.outward ? s.type.outward : s.type.inward);

	/** The new-issue form, for a sub-issue of this one. */
	let adding = $state(false);

	let attaching = $state(false);
	let dragging = $state(false);
	async function addFiles(files: File[]) {
		if (!ordinary || !files.length || !loaded || !rich || attaching) return;
		attaching = true;
		try {
			await attach(issue.key, files);
		} catch (e) {
			onerror(e);
		} finally {
			attaching = false;
		}
	}
	function dragOver(e: DragEvent) {
		if (!e.dataTransfer?.types.includes('Files')) return;
		const inline = !!(e.target as Element).closest('[contenteditable=true]');
		dragging = ordinary && loaded && rich && !attaching && !inline;
		if (e.defaultPrevented) return;
		e.preventDefault(); // a drop elsewhere must never navigate away from an unfinished draft
		e.dataTransfer.dropEffect = (inline && ordinary) || dragging ? 'copy' : 'none';
	}
	function dropFiles(e: DragEvent) {
		dragging = false;
		if (e.defaultPrevented || !e.dataTransfer?.files.length) return;
		e.preventDefault();
		if (!ordinary) return;
		if (!(e.target as Element).closest('[contenteditable=true]')) addFiles([...e.dataTransfer.files]);
	}
	async function upload(files: File[]): Promise<Pm[]> {
		try {
			const added = await attach(issue.key, files);
			if (added.some((a) => !a.mediaId)) onerror(new Error('Attached to the issue. Jira could not display every file inline.'));
			return added.flatMap((a) => (a.mediaId ? [mediaNode(a, a.mediaId)] : []));
		} catch (e) {
			onerror(e);
			return [];
		}
	}
	let activityPanel = $state<ReturnType<typeof IssueActivity>>();
	const jumpLabel = $derived(activityPanel?.jumpLabel());
</script>

<!-- another issue, a row to open it -->
{#snippet ref(r: Ref, remove?: () => void)}
	<div class="group/ref flex h-row w-full min-w-0 items-center rounded-md hover:bg-hover pointer-coarse:min-h-11">
		<button class="flex h-full min-w-0 flex-1 items-center gap-2 px-2 text-left" onclick={() => onopen(r.key)}>
			<StatusIcon cat={r.status.cat} name={r.status.name} />
			<JiraIcon url={r.typeIcon} title={r.type} />
			<span class="max-w-[35%] truncate text-small text-text-muted tabular-nums">{r.key}</span>
			<span class="min-w-0 flex-1 truncate text-text">{r.summary}</span>
		</button>
		{#if remove}
			<button class="grid size-control shrink-0 place-items-center rounded-md text-text-faint opacity-0 group-hover/ref:opacity-100 focus-visible:opacity-100 pointer-coarse:size-11 pointer-coarse:opacity-100 hover:bg-selected hover:text-danger" aria-label="Remove link to {r.key}" title="Remove link" onclick={remove}><X class="size-icon-sm" /></button>
		{/if}
	</div>
{/snippet}

{#snippet skeleton(lines: number)}
	<div class="flex animate-pulse flex-col gap-2.5 py-1" aria-label="Loading">
		{#each { length: lines }, n (n)}<div class="h-3 rounded bg-hover" style:width="{[92, 78, 85, 60][n % 4]}%"></div>{/each}
	</div>
{/snippet}

{#snippet jiraLink()}
	<a class="grid size-control shrink-0 place-items-center pointer-coarse:size-11 rounded-md text-text-faint hover:bg-hover hover:text-text" href="{site}/browse/{issue.key}" target="_blank" rel="noreferrer" aria-label="Open in Jira" title="Open in Jira (O)"><ExternalLink class="size-icon" /></a>
{/snippet}

{#snippet starIssue()}
	{#if $canPin}
		<button class="grid size-control shrink-0 place-items-center rounded-full hover:bg-hover {starred ? 'text-warning' : 'text-text-faint'}"
			aria-pressed={starred} aria-label={starred ? 'Remove issue from Favorites' : 'Add issue to Favorites'} title={starred ? 'Remove issue from Favorites' : 'Add issue to Favorites'}
			onclick={() => toggleIssueFavorite(issue.key).catch(onerror)}>
			<Star class="size-icon-sm {starred ? 'fill-current' : ''}" />
		</button>
	{/if}
{/snippet}

<svelte:window onfocus={recoverAccess} ononline={recoverAccess} onpageshow={(e) => { if (e.persisted) recoverAccess(); }} />
<svelte:document onvisibilitychange={recoverAccess} />

<aside
	bind:clientWidth={width}
	class="@container group/detail relative flex min-h-0 w-full flex-1 flex-col bg-surface"
	onclickcapture={look}
	ondragover={dragOver}
	ondragleave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) dragging = false; }}
	ondrop={dropFiles}
>
	{#if dragging}
		<div class="pointer-events-none absolute inset-2 z-20 grid place-items-center rounded-lg border-2 border-dashed border-accent bg-accent-tint/80 text-accent">Drop files to attach to {issue.key}</div>
	{/if}
	<div class="flex h-11 shrink-0 items-center gap-1.5 px-3 text-text-muted @max-[38rem]:gap-0 @max-[38rem]:px-1 [&>button]:shrink-0 [&>a]:shrink-0 pointer-coarse:[&>button]:size-11 pointer-coarse:[&>a]:size-11">
		{#if full}
			<button class="grid size-control place-items-center rounded-md hover:bg-hover hover:text-text" aria-label="Back to list" title="Back to list (Esc)" onclick={onclose}><ArrowLeft class="size-icon" /></button>
		{/if}
		{#if !shortHeader}
			<div class="flex min-w-0 items-center gap-1.5 overflow-hidden">
				<ProjectIcon name={issue.project.name} avatar={issue.project.avatar} />
				<span class="truncate max-sm:hidden">{issue.project.name}</span>
				{#if issue.parent}
					<span class="text-text-faint">›</span>
					<button class="flex min-w-0 items-center gap-1.5 rounded px-1 hover:bg-hover hover:text-text" title="{issue.parent.key} {issue.parent.summary}" onclick={() => onopen(issue.parent!.key)}>
						<JiraIcon url={issue.parent.typeIcon} title={issue.parent.type} />
						<span class="truncate tabular-nums">{issue.parent.key}</span>
						<span class="max-w-48 truncate max-md:hidden">{issue.parent.summary}</span>
					</button>
				{/if}
				<span class="text-text-faint">›</span>
			</div>
		{/if}
		<span class="flex min-w-0 items-center @min-[38rem]:shrink-0">
			<button
				class="h-control min-w-0 truncate rounded-md px-1 tabular-nums hover:bg-hover pointer-coarse:h-11 {copied === 'key' ? 'text-success' : 'text-text'}"
				aria-label="Copy {issue.key}"
				title="Copy issue key"
				onclick={() => copy('key')}>{issue.key}</button>
			<span class="sr-only" aria-live="polite">{copied === 'key' ? 'Issue key copied' : copied === 'link' ? 'Jira link copied' : ''}</span>
			<button
				class="grid size-control shrink-0 place-items-center justify-items-start rounded-md pl-1 text-text-muted hover:bg-hover hover:text-text pointer-coarse:size-11"
				aria-label="Copy link to {issue.key}"
				title="Copy link to Jira (⌘.)"
				onclick={() => copy('link')}>{#if copied === 'link'}<Check class="size-icon-sm text-success" />{:else}<Link class="size-icon-sm" />{/if}</button
			>
		</span>
		<span class="ml-auto"></span>
		{#if !shortHeader}{@render starIssue()}{/if}
		{#if !side && (nav || !full || issue.watching !== undefined)}
			<div class="flex shrink-0 items-center gap-1 max-md:glass max-md:gap-0 max-md:rounded-full max-md:*:rounded-full max-md:*:text-text pointer-coarse:[&>button]:size-11 pointer-coarse:[&>button]:justify-center @max-[22rem]:[&>button]:w-10">
				<IssueControls {issue} {nav} {shortHeader} onopen={full ? undefined : onopen} {onerror} />
			</div>
		{/if}
		{#if !tightHeader || side}{@render jiraLink()}{/if}
		{#if !full}
			<button class="grid size-control place-items-center rounded-md text-text-faint hover:bg-hover hover:text-text" aria-label="Close" title="Close (Space)" onclick={onclose}><X class="size-4" /></button>
		{/if}
	</div>

	<!-- a grid: the text, then the activity under it, with the properties beside both (wide) or under the text (narrow).
	     Wide, as Linear's: the text column stops at a readable width and the pair is centred in the panel -->
	<div bind:this={scroller} class="grid [touch-action:pan-y_pinch-zoom] min-h-0 flex-1 content-start overflow-y-auto pb-(--page-bottom) @min-[48rem]:grid-cols-[minmax(0,51rem)_var(--props)] @min-[48rem]:grid-rows-[auto_1fr] @min-[48rem]:justify-center" style:--props="{$propsWidth}rem">
		<IssueProperties {onopen} {issue} {compact} {onclose} {onerror} {onstatus}>
			{#snippet children(basics)}
				<!-- the text in a readable column: 46rem and its padding -->
				<div class="flex min-w-0 flex-col gap-3 p-5 pt-4 max-md:px-3.5 max-md:pt-1 @min-[48rem]:px-10 @min-[48rem]:pt-8 @min-[48rem]:[grid-area:1/1]">
					<div class="group/description mx-auto flex w-full max-w-[46rem] flex-col gap-2">
						{#if shortHeader && issue.parent}
							<button class="-mb-1 flex min-h-control max-w-full items-center self-start rounded-md text-left text-small text-text-muted hover:text-text pointer-coarse:min-h-11" title={issue.parent.summary} onclick={() => onopen(issue.parent!.key)}>
								<span class="flex min-w-0 items-center gap-1.5 rounded-full bg-hover px-2 py-1">
									<ChevronUp class="size-icon-sm shrink-0" /><span class="sr-only">Parent</span>
									<JiraIcon url={issue.parent.typeIcon} title={issue.parent.type} />
									<span class="max-w-28 shrink-0 truncate font-medium">{issue.parent.key}</span>
									<span class="min-w-0 truncate">{issue.parent.summary}</span>
								</span>
							</button>
						{/if}
						<!-- a one-line title that wraps: Enter saves instead of breaking the line -->
						<div class="flex items-start gap-2">
						{#key issue.summary}
							<textarea
								class="field-sizing-content -mx-2 min-w-0 flex-1 resize-none rounded-md bg-transparent px-2 py-1 font-medium tracking-[-0.01em] break-words text-text outline-none focus:bg-hover {full ? 'text-[1.375rem]' : 'text-[1.125rem]'}"
								rows="1"
								value={issue.summary}
								onblur={(e) => rename(issue.key, e.currentTarget.value).catch(onerror)}
								onkeydown={(e) => e.key === 'Enter' && (e.preventDefault(), e.currentTarget.blur())}
							></textarea>
						{/key}
						{#if shortHeader}{@render starIssue()}{/if}
						{#if tightHeader && !side}{@render jiraLink()}{/if}
						</div>
						{#key issue.key}
							<PlanningLinks {issue} row={ref} />
							<AssetLinks {issue} />
						{/key}
						{#if compact}
							<dl class="flex flex-wrap items-center gap-x-1.5 gap-y-2 py-1 text-small [&>dt]:sr-only [&>dd]:h-chip [&>dd]:min-h-0 [&>dd]:max-w-full [&>dd]:rounded-full [&>dd]:border [&>dd]:bg-card [&>dd]:px-2 [&>dd>*]:min-w-0 [&>dd>*]:gap-x-1.5 [&>dd>*]:rounded-full [&>dd>[role=button]]:-mr-2 [&>dd>button]:-mr-2 pointer-coarse:[&>dd]:h-9 pointer-coarse:[&>dd>*]:min-h-11">
								{@render basics()}
							</dl>
						{/if}
						{#if !loaded}
							{@render skeleton(4)}
						{:else if description}
							<Editor class="-mx-2 rounded-md px-2 py-1" content={description} placeholder="Add description…" people={findPeople} {linkedIssue} upload={ordinary ? upload : undefined} onsave={(d) => describe(issue.key, toAdf(d)).then(() => true, (e) => (onerror(e), false))} />
						{:else if issue.description}
							<!-- Server/DC's wiki markup; wiki.ts escapes it and links only http(s) -->
							<div class="tiptap">{@html wiki(typeof issue.description === 'string' ? issue.description : '')}</div>
						{:else}
							<p class="text-text-faint">No description</p>
						{/if}
						<IssueFiles {issue} {ordinary} {attaching} {addFiles} {onerror} />
					</div>

					{#if loaded}
						<div class="mx-auto w-full max-w-[46rem] divide-y border-t">
							<RelatedSection title="Sub-issues" Icon={ListTree} count={issue.subtasks?.length ?? 0} {done} action="Add sub-issue" onadd={() => (adding = true)}>
								{#each issue.subtasks ?? [] as s (s.key)}{@render ref(s)}{/each}
							</RelatedSection>
							<RelatedSection title="Relationships" Icon={Link} count={issue.links?.length ?? 0} action="Link an issue" onadd={addLink}>
								{#each links as [label, ls] (label)}
									<h3 class="mt-1 text-small font-medium text-text-muted first-letter:uppercase">{label}</h3>
									{#each ls ?? [] as l (l.id)}{@render ref(l.issue, l.id.startsWith('pending-') ? undefined : () => unlink(issue.key, l.id).catch(onerror))}{/each}
								{/each}
							</RelatedSection>
							<WebLinks {issue} {onerror} />
						</div>
					{/if}
				</div>

			{/snippet}
		</IssueProperties>
		<IssueActivity {issue} {ordinary} {access} {upload} {onerror} {skeleton} {focusReply}
			bind:this={activityPanel} bind:reply retryAccess={() => retry++} />
	</div>
	{#if compact && jumpLabel && reply && showReplyLink}
		<div class="shrink-0 border-t px-3 pt-1 pb-[calc(var(--page-bottom)+0.25rem)] group-has-[[contenteditable=true]:focus,textarea:focus,[aria-label=Formatting]:focus-within]/detail:hidden">
			<button class="flex min-h-11 w-full items-center gap-2 rounded-md px-2 text-left text-text-muted hover:bg-hover" onclick={focusReply}>
				<MessageSquare class="size-icon-sm" />{jumpLabel}
			</button>
		</div>
	{/if}
</aside>

{#if linking}
	{@const l = linking}
	{#if !l.side}
		<Picker anchor={l.anchor} owner={l.owner} options={sides.map((s) => ({ id: `${s.type.id}:${s.outward}`, label: `${issue.key} ${sideLabel(s)}…`, value: s }))} placeholder="Link as…" onpick={(s: Side) => (linking = { ...l, side: s })} onclose={() => linking?.side || (linking = null)} />
	{:else}
		{@const side = l.side}
		<Picker
			anchor={l.anchor}
			owner={l.owner}
			options={candidates.map((r) => ({ id: r.key, label: `${r.key} ${r.summary}`, value: r }))}
			placeholder="{issue.key} {sideLabel(side)}…"
			onquery={(q) => findIssues(q, issue.key, (r) => (candidates = r)).then((r) => (candidates = r))}
			onpick={(r: Ref) => link(issue.key, side.type, side.outward, r).catch(onerror)}
			onback={() => (linking = { ...l, side: undefined })}
			onclose={() => (linking = null)}
		>
			{#snippet icon(r: Ref)}<StatusIcon cat={r.status.cat} name={r.status.name} />{/snippet}
		</Picker>
	{/if}
{/if}

{#if adding}
	<CreateIssue parent={issue.key} onclose={() => (adding = false)} oncreated={() => open(issue.key, true)} />
{/if}

{#if viewing}
	<ImageViewer images={viewing.images} bind:index={viewing.index} from={viewing.from} onclose={() => (viewing = null)} />
{/if}
