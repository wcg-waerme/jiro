<script lang="ts" module>
	import { kept } from '#lib/shared/helpers/ui.ts';
	/** Comments alone, or Activity: the changes among them. */
	const feed = kept<'comments' | 'activity'>('feed', 'comments');
	/** The feed newest first, the comment box above it (Jira's way), or oldest first with the box under it (Linear's). */
	const newest = kept('feed.newest', true);
</script>

<script lang="ts">
	import { onDestroy, tick, untrack } from 'svelte';
	import ArrowDownUp from '@lucide/svelte/icons/arrow-down-up';
	import Reply from '@lucide/svelte/icons/reply';
	import Send from '@lucide/svelte/icons/send';
	import PenLine from '@lucide/svelte/icons/pen-line';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import X from '@lucide/svelte/icons/x';
	import { toAdf, toPm, type Adf, type Pm } from '#lib/shared/jira/adf.ts';
	import { Editor, html } from '#lib/shared/components/editor/index.ts';
	import { quiet } from '#lib/shared/jira/fields.ts';
	import { wiki } from '#lib/shared/jira/wiki.ts';
	import { type Comment, type Issue, type Rich } from '#lib/shared/jira/api.ts';
	import { commentFeed, type CommentDraft } from '#lib/modules/issue/model/index.ts';
	import { comment, deleteComment, draftsFor, beginDraft, registerComposer, restoreDraft, editComment, findPeople, linkedIssue, fieldMeta, metaKey, open } from '#lib/modules/issue/model/index.ts';
	import { me } from '#lib/modules/session/model/index.ts';
	import { ago, rem } from '#lib/shared/helpers/ui.ts';
	import { Avatar } from '#lib/shared/components/avatar/index.ts';
	import { RequestComposer } from '#lib/modules/issue/components/request-composer/index.ts';
	import { requestAudiences, sameSession, sendCustomerDocument, type RequestAccess, type RequestAudience } from '#lib/modules/issue/model/index.ts';
	import { when } from '#lib/shared/helpers/ui.ts';

	let { issue, ordinary, access, retryAccess, upload, onerror, skeleton, focusReply, reply = $bindable() }: {
		issue: Issue;
		onerror: (e: unknown) => void;
		ordinary: boolean;
		access: RequestAccess | 'checking';
		retryAccess: () => void;
		upload: (files: File[]) => Promise<Pm[]>;
		skeleton: import('svelte').Snippet<[number]>;
		focusReply: () => void;
		reply?: HTMLFormElement;
	} = $props();
	const account = me.get();
	const meta = $derived($fieldMeta[metaKey(issue)]);
	const site = $derived($me?.site ?? '');
	const rich = $derived($me?.kind === 'cloud');
	const loaded = $derived(issue.description !== undefined);
	const activity = $derived(commentFeed(issue.comments ?? [], $newest, $feed === 'activity' ? issue.history ?? [] : undefined));
	let hasRequestDraft = $state(false);
	// JSM can omit the visibility flag in Jira's ordinary comment list.
	const unlabelled = $derived(ordinary ? '' : (issue.comments ?? []).filter((c) => c.jsdPublic == null && !c.pending).map((c) => c.id).join(','));
	let audiences = $state<Record<string, RequestAudience>>({});
	$effect(() => {
		if (!account || !unlabelled || access === 'checking') return;
		let active = true;
		requestAudiences(untrack(() => issue.key), account, unlabelled.split(',')).then((result) => {
			if (active && sameSession(account)) audiences = result;
		}).catch(() => { /* Visibility stays unknown. */ });
		return () => (active = false);
	});
	const audienceOf = (c: Comment) => c.jsdPublic == null ? audiences[c.id] : c.jsdPublic ? 'public' : 'internal';
	const commentUrl = (c: Pick<Comment, 'id'>) => `${site}/browse/${encodeURIComponent(issue.key)}?focusedCommentId=${encodeURIComponent(c.id)}`;

	// An older queued comment can return to this issue without an audience.
	// Keep it separate for manual review, never seed a customer reply with it.
	const drafts = draftsFor(account?.site, account?.user.id);
	const left = untrack(() => drafts?.get()[issue.key]);
	let parentId = $state(typeof left === 'object' ? left.replyTo : undefined);
	const parent = $derived(parentId && issue.comments?.find((c) => c.id === parentId));
	const allowed = (c?: Comment) => !!c && !c.pending && !c.restricted && c.jsdPublic !== false;
	const blocked = $derived(!!parentId && (!rich || !parent || !allowed(parent) || !!parent.parentId));
	const review = $derived(Object.entries($drafts ?? {}).filter(([slot, value]) => slot.startsWith(issue.key + ':review:') && value));
	function snapshot(value: Pm): CommentDraft {
		const result: CommentDraft = $state.snapshot(value);
		if (parentId) result.replyTo = parentId;
		else delete result.replyTo;
		return result;
	}
	let draft = $state(typeof left === 'string' ? left : '');
	let doc = $state<Pm>();
	// a refused comment's document, put back into the composer
	let back = $state<Pm>(left && typeof left === 'object' ? (left as Pm) : { type: 'doc', content: [{ type: 'paragraph' }] });
	$effect(() => {
		// the editor hands its document over once mounted
		if (!ordinary || !drafts || $me?.site !== account?.site || $me?.user.id !== account?.user.id || (rich && !doc)) return;
		const now = rich ? doc && toAdf(doc) && snapshot(doc) : draft.trim() && draft;
		const key = untrack(() => issue.key);
		drafts.setKey(key, now || undefined);
	});
	// Remount empty as soon as the optimistic pending comment appears.
	let sent = $state(0);
	let replyUploads = $state(0);
	function replaceDraft(value?: string | CommentDraft) {
		if (!rich || typeof value === 'string') {
			draft = typeof value === 'string' ? value : '';
			return;
		}
		const focused = reply?.contains(document.activeElement);
		parentId = value?.replyTo;
		back = value ?? { type: 'doc', content: [{ type: 'paragraph' }] };
		doc = value;
		sent++;
		if (focused) tick().then(focusReply);
	}
	if (account) {
		const key = untrack(() => issue.key);
		onDestroy(registerComposer(account.site, account.user.id, key, {
			read() {
				if (!rich) return draft;
				const current = doc ?? back;
				return toAdf(current) ? snapshot(current) : undefined;
			},
			replace: replaceDraft,
			review: (slot, value) => drafts?.setKey(slot, value)
		}));
	}
	let preparing = $state(false);
	const hasComment = $derived(!!(rich ? doc && toAdf(doc) : draft.trim()));

	function resume(slot: string, value: string | CommentDraft) {
		if (preparing || replyUploads || hasComment || !ordinary || !sameSession(account)) return;
		drafts?.setKey(issue.key, value);
		replaceDraft(value);
		drafts?.setKey(slot, undefined);
		tick().then(focusReply);
	}

	// Cloud threads use the root comment. Never copy another author's name or
	// text into the document, even on Server/DC where only links are available.
	function replyTo(c: Comment, root?: Comment) {
		if (!ordinary || !c.id || c.pending || preparing || !sameSession(account) || !allowed(c)) return;
		if (rich) {
			if (!root || !allowed(root)) return;
			parentId = root.id;
		} else {
			const prefix = `[In reply to this comment|${commentUrl(c)}]\n`;
			if (!draft.startsWith(prefix)) draft = prefix + draft;
		}
		focusReply();
	}

	function send() {
		if (!ordinary || replyUploads || preparing || blocked || !sameSession(account)) return;
		const body: Rich = rich ? (doc ? toAdf(doc) : null) : draft.trim();
		if (!body) return;
		const key = issue.key;
		const lost = rich && doc ? snapshot(doc) : draft;
		// A second submission can be waiting for another tab. Keep its draft until the queue has it.
		const finish = account && beginDraft(account.site, account.user.id, key, lost);
		if (!finish) return;
		preparing = true;
		let handedOff = false;
		comment(key, body, () => {
			handedOff = true;
			preparing = false;
			finish(true);
		}, parentId).catch((e) => {
			preparing = false;
			finish(false);
			if (handedOff && account && me.get()?.user.id === account.user.id && me.get()?.site === account.site)
				restoreDraft(account.site, account.user.id, key, lost);
			onerror(e);
		});
	}
	const text = (r: Rich) => (typeof r === 'string' ? r : '');

	// one of my comments edited in place: its document (Cloud) or wiki markup (Server/DC) while it is
	// ponytail: only my own comments; Jira lets admins edit anyone's, ask Jira's permissions if that's wanted
	const mine = (c: Comment) => !c.pending && !!c.author && c.author.id === $me?.user.id;
	const editableReply = (c: Comment) => !ordinary && rich && access === 'agent' && mine(c) &&
		audienceOf(c) === 'public' && typeof c.body === 'object' && c.body?.type === 'doc';
	let editing = $state<{ id: string; doc?: Pm; initial: Pm; draft: string; customer?: Adf } | null>(null);
	let editUploads = $state(0);
	let savingEdit = $state(false);
	function startEdit(c: Comment) {
		if (!mine(c) || (!ordinary && !editableReply(c))) return;
		const customer = !ordinary && c.body && typeof c.body !== 'string' ? c.body : undefined;
		editing = { id: c.id, customer, initial: toPm(typeof c.body === 'string' ? null : c.body, issue.attachments), draft: text(c.body) };
	}
	// a long comment folds to its first 12rem, a short one (under 16rem) never: unfolding it would save little scrolling
	const heights = $state<Record<string, number>>({});
	const unfolded = $state<Record<string, boolean>>({});
	const long = (id: string) => (heights[id] ?? 0) > 16 * rem();
	async function saveEdit() {
		if (!editing || editUploads || savingEdit) return;
		const body: Rich = rich ? (editing.doc ? toAdf(editing.doc) : null) : editing.draft.trim();
		if (!body) return;
		const atSave = rich ? editing.doc : editing.draft;
		savingEdit = true;
		try {
			if (editing.customer) {
				if (ordinary || !account || typeof body === 'string') return;
				await sendCustomerDocument(issue, account, body, { id: editing.id, original: editing.customer });
				if (sameSession(account)) await open(issue.key, true);
			} else if (ordinary) await editComment(issue.key, editing.id, body);
			else return;
			if (editing && !editUploads && (rich ? editing.doc : editing.draft) === atSave) editing = null;
		} catch (e) {
			onerror(e);
		} finally {
			savingEdit = false;
		}
	}
	function remove(c: Comment) {
		if (confirm('Delete this comment?')) deleteComment(issue.key, c.id).catch(onerror);
	}


	export function jumpLabel() {
		if (editing) return null;
		return (ordinary ? hasComment : hasRequestDraft) ? 'Continue draft' : 'Add a comment…';
	}
</script>

<div class="flex min-w-0 flex-col px-5 pt-5 pb-5 @min-[48rem]:px-10 @min-[48rem]:pt-1 @min-[48rem]:[grid-area:2/1]">
	<section class="mx-auto flex w-full max-w-[46rem] flex-col gap-3 border-t pt-5">
		<h2 class="flex items-center">
			<select class="-ml-1.5 h-control rounded-md bg-transparent px-1 font-medium text-text hover:bg-hover" aria-label="Show" bind:value={$feed}>
				<option value="comments">Comments</option>
				<option value="activity">Activity</option>
			</select>
			<button class="ml-auto flex h-control items-center gap-1.5 rounded-md px-1.5 text-small text-text-muted hover:bg-hover hover:text-text" title="Order of comments and changes" onclick={() => newest.set(!$newest)}>
				<ArrowDownUp class="size-icon-sm" />{$newest ? 'Newest first' : 'Oldest first'}
			</button>
		</h2>
		{#each review as [slot, value] (slot)}
			{#if value}
				<details class="rounded-md border p-2 text-small">
					<summary>Saved draft · check Jira before resending</summary>
					{#if typeof value === 'string'}<p class="whitespace-pre-wrap">{value}</p>
					{:else}<fieldset disabled class="tiptap min-w-0">{@html html(toAdf(value), issue.attachments)}</fieldset>{/if}
					<div class="flex flex-wrap gap-2">
						{#if ordinary && rich === (typeof value === 'object')}
							<button class="min-h-control rounded-md px-2 text-link hover:bg-hover disabled:opacity-50 pointer-coarse:min-h-11"
								disabled={preparing || !!replyUploads || hasComment} onclick={() => resume(slot, value)}>Resume draft</button>
						{/if}
						<button class="min-h-control rounded-md px-2 text-text-muted hover:bg-hover pointer-coarse:min-h-11"
							onclick={() => confirm('Discard this saved draft?') && drafts?.setKey(slot, undefined)}>Discard draft</button>
					</div>
				</details>
			{/if}
		{/each}
		{#if ordinary}
			{@render composer()}
		{:else}
			{#if draft || toAdf(back)}
				<details class="rounded-md border p-2 text-small">
					<summary>Unsent Jira comment · review before copying</summary>
					{#if draft}<p class="whitespace-pre-wrap">{draft}</p>
					{:else}<fieldset disabled class="tiptap min-w-0">{@html html(toAdf(back), issue.attachments)}</fieldset>{/if}
				</details>
			{/if}
			{#if account && access === 'agent'}
				<RequestComposer {issue} {account} {onerror} newest={$newest} bind:form={reply} bind:hasDraft={hasRequestDraft} />
			{:else if access === 'checking'}
				<p class="text-small text-text-muted">Checking comment access…</p>
			{:else}
				<div class="flex flex-wrap items-center gap-2 text-small text-text-muted" role="status">
					{access === 'denied' ? 'No agent access to this request.' : 'Could not verify comment access.'}
					<button class="min-h-control rounded-md border px-2 hover:bg-hover pointer-coarse:min-h-11" onclick={() => { retryAccess(); void open(issue.key); }}>Retry</button>
					<a class="text-link hover:underline" href="{site}/browse/{issue.key}" target="_blank" rel="noreferrer">Open request in Jira</a>
				</div>
			{/if}
		{/if}
		{#if !loaded}
			{@render skeleton(3)}
		{:else if $feed === 'activity' && !$newest}{@render created()}{/if}
		{#each activity as e (e.comment?.id ?? `h${e.change?.id}`)}
			{#if e.comment}
				{@const c = e.comment}
				{@const nested = $feed === 'comments' && c.parentId && e.root}
				<article data-comment-id={c.id} data-parent-id={c.parentId}
					class="group/comment flex min-w-0 flex-col gap-1.5 rounded-lg border bg-card px-3 py-2.5 {nested ? 'ml-4 border-l-2 border-l-accent/50 @min-[38rem]:ml-8' : ''} {c.pending ? 'opacity-60' : ''}">
					<div class="flex items-center gap-2">
						<Avatar user={c.author} class="size-5 text-[0.5625rem]" />
						<span class="min-w-0 truncate font-medium text-text">{c.author?.name ?? 'Someone'}</span>
						<span class="shrink-0 text-small text-text-faint" title={new Date(c.created).toLocaleString()}>{c.pending ? 'sending…' : ago(c.created)}</span>
						{#if !editing && ((ordinary && mine(c)) || editableReply(c))}
							<span class="ml-auto flex gap-0.5 opacity-0 group-hover/comment:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
								<button class="grid size-7 place-items-center rounded-md text-text-faint hover:bg-hover hover:text-text pointer-coarse:size-11" aria-label={ordinary ? 'Edit comment' : 'Edit customer reply'} title="Edit" onclick={() => startEdit(c)}><PenLine class="size-icon-sm" /></button>
								{#if ordinary}<button class="grid size-7 place-items-center rounded-md text-text-faint hover:bg-hover hover:text-danger pointer-coarse:size-11" aria-label="Delete comment" title="Delete" onclick={() => remove(c)}><Trash2 class="size-3.5" /></button>{/if}
							</span>
						{/if}
					</div>
					{#if c.parentId && !nested}
						<a class="flex min-w-0 items-center gap-1.5 self-start text-small text-link hover:underline" href={commentUrl({ id: c.parentId })} target="_blank" rel="noreferrer">
							<Reply class="size-icon-sm shrink-0" /><span class="truncate">{e.root?.author ? 'Reply to ' + e.root.author.name : 'View parent comment in Jira'}</span>
						</a>
					{/if}
					{#if ordinary && (c.restricted || e.root?.restricted)}
						<a class="self-start text-small text-link hover:underline" href={commentUrl(c)} target="_blank" rel="noreferrer">Restricted comment · open in Jira</a>
					{/if}
					{#if !ordinary}
						{@const audience = audienceOf(c)}
						<span class="self-start rounded-md bg-accent-tint px-1.5 py-0.5 text-small text-text-muted">
							{audience === 'public' ? 'Visible to customers' : audience === 'internal' ? 'Internal note' : 'Visibility unknown'}
						</span>
						{#if mine(c) && !editableReply(c)}
							<a class="self-start text-small text-link hover:underline" href={commentUrl(c)} target="_blank" rel="noreferrer">Open comment in Jira</a>
						{/if}
					{/if}
					{#if editing?.id === c.id && (ordinary ? !editing.customer : editing.customer && editableReply(c))}
						<!-- svelte-ignore a11y_no_noninteractive_element_interactions: Esc from the editor inside it -->
						<form class="flex flex-col gap-2" onsubmit={(e) => (e.preventDefault(), saveEdit())} onkeydown={(e) => e.key === 'Escape' && !e.defaultPrevented && (e.stopPropagation(), !editUploads && !savingEdit && (editing = null))}>
							{#if rich}
								<div class="rounded-md border px-1 ring-within"><Editor class="min-h-12" content={editing.initial} bind:doc={editing.doc} bind:uploading={editUploads} people={findPeople} {linkedIssue} upload={ordinary ? upload : undefined} onsubmit={saveEdit} /></div>
							{:else}
								<!-- svelte-ignore a11y_autofocus -->
								<textarea class="field-sizing-content min-h-12 resize-none rounded-md border bg-transparent px-1 text-text" aria-label="Comment" autofocus bind:value={editing.draft} onkeydown={(e) => e.key === 'Enter' && (e.metaKey || e.ctrlKey) && (e.preventDefault(), saveEdit())}></textarea>
							{/if}
							<div class="flex justify-end gap-2">
								<button type="button" class="h-control rounded-md px-3 text-text-muted hover:bg-hover disabled:opacity-50 pointer-coarse:min-h-11" disabled={savingEdit || !!editUploads} onclick={() => (editing = null)}>Cancel</button>
								<button class="h-control rounded-md bg-accent px-3 text-on-accent hover:opacity-90 disabled:opacity-50 pointer-coarse:min-h-11" disabled={savingEdit || !!editUploads || (rich ? !(editing.doc && toAdf(editing.doc)) : !editing.draft.trim())}>Save</button>
							</div>
						</form>
					{:else}
						<div class="overflow-hidden {long(c.id) && !unfolded[c.id] ? 'max-h-48 mask-b-from-50%' : ''}">
							{#if typeof c.body === 'string' || !c.body}
								<div class="tiptap" bind:clientHeight={heights[c.id]}>{@html wiki(text(c.body))}</div>
							{:else}
								<!-- generateHTML escapes text, and adf.ts keeps only http(s) and mailto links -->
								<!-- Static task boxes reflect Jira. Only the edit form may change them. -->
								<fieldset disabled class="tiptap min-w-0 [&_label]:cursor-default" bind:clientHeight={heights[c.id]}>{@html html(c.body, issue.attachments, commentUrl(c))}</fieldset>
							{/if}
						</div>
						{@const canReply = ordinary && c.id && !c.pending && allowed(c) && (!rich || allowed(e.root))}
						{#if long(c.id) || canReply}
							<div class="-my-1 flex items-center justify-between gap-2 text-small text-text-muted">
								{#if canReply}
									<button class="-ml-1.5 flex min-h-control items-center gap-1.5 rounded-md px-1.5 hover:bg-hover hover:text-text pointer-coarse:min-h-11"
										title={rich ? 'Reply in this thread' : 'Reply with a link to this comment'} disabled={preparing} onclick={() => replyTo(c, e.root)}>
										<Reply class="size-icon-sm" />Reply
									</button>
								{/if}
								{#if long(c.id)}<button class="min-h-control hover:text-text pointer-coarse:min-h-11" onclick={() => (unfolded[c.id] = !unfolded[c.id])}>{unfolded[c.id] ? 'Show less' : 'Show more'}</button>{/if}
							</div>
						{/if}
					{/if}
				</article>
			{:else if e.change}
				{@const h = e.change}
				<!-- a change is a quiet line between comments -->
				{#each h.items.filter((i) => !quiet(i.id, meta)) as i, n (n)}
					<p class="flex min-w-0 items-start gap-2 text-small text-text-faint" title={new Date(h.created).toLocaleString()}>
						<Avatar user={h.author} class="mt-[0.15em] size-4 shrink-0 text-[0.4375rem]" />
						<!-- wraps instead of cutting off: on a phone the cut was the new value -->
						<span class="min-w-0 break-words">
							<span class="text-text-muted">{h.author?.name ?? 'Someone'}</span>
							{#if i.added || i.removed}
								{#if i.added?.length}added {i.field} <span class="text-text-muted">{i.added.join(', ')}</span>{/if}{#if i.added?.length && i.removed?.length}, {/if}{#if i.removed?.length}removed {i.added?.length ? '' : `${i.field} `}<span class="line-through">{i.removed.join(', ')}</span>{/if}
							{:else}
								{@const from = i.from && i.date ? when(i.from) : i.from}
								{@const to = i.to && i.date ? when(i.to) : i.to}
								{#if (from?.length ?? 0) > 80 || (to?.length ?? 0) > 80}changed {i.field}{:else if !to}removed {i.field}{#if from} <span class="line-through">{from}</span>{/if}{:else if !from}set {i.field} to <span class="text-text-muted">{to}</span>{:else}changed {i.field}
									<span class="line-through">{from}</span> → <span class="text-text-muted">{to}</span>{/if}
							{/if}
							· {ago(h.created)}
						</span>
					</p>
				{/each}
			{/if}
		{/each}
		{#if loaded && $feed === 'activity' && $newest}{@render created()}{/if}
	</section>
</div>

{#snippet created()}
	<p class="flex items-center gap-2 text-small text-text-faint">
		<Avatar user={issue.reporter} class="size-4 text-[0.4375rem]" />
		<span><span class="text-text-muted">{issue.reporter?.name ?? 'Someone'}</span> created the issue · {ago(issue.created)}</span>
	</p>
{/snippet}

{#snippet composer()}
	<form bind:this={reply} inert={preparing} aria-busy={preparing} class:order-last={!$newest} class="group/composer flex min-w-0 flex-col rounded-lg border bg-card px-1.5 py-1 ring-within" onsubmit={(e) => (e.preventDefault(), send())}>
		{#if parentId}
			<div class="flex min-w-0 items-center gap-1.5 border-b pl-1 text-small text-text-muted">
				<Reply class="size-icon-sm shrink-0" />
				<a href={commentUrl({ id: parentId })} target="_blank" rel="noreferrer" class="min-w-0 flex-1 truncate hover:text-link hover:underline">
					{blocked ? 'Thread unavailable · check Jira' : 'Replying to ' + (parent && parent.author?.name || 'this thread')}
				</a>
				<button type="button" class="grid size-control shrink-0 place-items-center rounded-md hover:bg-hover pointer-coarse:size-11"
					aria-label="Cancel reply" title="Cancel reply and keep the text" onclick={() => { parentId = undefined; focusReply(); }}><X class="size-icon-sm" /></button>
			</div>
		{/if}
		{#snippet submit()}
			<button type="submit" class="size-control shrink-0 self-end place-items-center rounded-md bg-accent text-on-accent hover:opacity-90 disabled:opacity-50 pointer-coarse:size-11 {hasComment || replyUploads ? 'grid' : 'hidden group-focus-within/composer:grid'}"
				aria-label={parentId ? 'Send reply' : 'Comment'} title={parentId ? 'Send reply (⌘↵)' : 'Comment (⌘↵)'} disabled={preparing || !!replyUploads || !hasComment || blocked}><Send class="size-icon" /></button>
		{/snippet}
		{#if rich}
			{#key sent}
				<Editor class="min-h-control px-1 [&_.tiptap]:py-1 pointer-coarse:[&_.tiptap]:py-2.5" content={back} bind:doc bind:uploading={replyUploads} people={findPeople} {linkedIssue} {upload} placeholder="Leave a comment…" onsubmit={send} {submit} />
			{/key}
		{:else}
			<textarea rows="1"
				class="field-sizing-content min-h-control resize-none bg-transparent px-1 py-1 text-text outline-none placeholder:text-text-faint pointer-coarse:py-2.5"
				placeholder="Leave a comment…"
				bind:value={draft}
				onkeydown={(e) => !e.isComposing && e.key === 'Enter' && (e.metaKey || e.ctrlKey) && (e.preventDefault(), send())}
			></textarea>
			{@render submit()}
		{/if}
	</form>
{/snippet}
