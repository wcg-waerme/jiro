<script lang="ts" module>
	import UsersRound from '@lucide/svelte/icons/users-round';
	import { kept } from '#lib/shared/helpers/ui.ts';

	const PROPS = 18;
	/** A property's name: beside its value, above it on a phone, as a field's label. */
	const LABEL = 'max-md:min-h-0 max-md:pt-3';
	/** The properties column's width in rem, dragged by its edge. */
	const propsWidth = kept('rem.props', PROPS);
	/** Comments alone, or Activity: the changes among them. */
	const feed = kept<'comments' | 'activity'>('feed', 'comments');
	/** The feed newest first, the comment box above it (Jira's way), or oldest first with the box under it (Linear's). */
	const newest = kept('feed.newest', true);
	/** Fields kept among the shown ones whatever the project's stats say, by field id (Jira's are the same in every project). */
	const pinned = kept<string[]>('fields.pinned', []);
</script>

<script lang="ts">
	import { onDestroy, tick, untrack } from 'svelte';
	import MessageSquare from '@lucide/svelte/icons/message-square';
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';
	import ArrowDownUp from '@lucide/svelte/icons/arrow-down-up';
	import Check from '@lucide/svelte/icons/check';
	import Link from '@lucide/svelte/icons/link';
	import Star from '@lucide/svelte/icons/star';
	import { canPin, favoriteIds, toggleIssueFavorite } from '#lib/modules/views/model/index.ts';
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import ChevronLeft from '@lucide/svelte/icons/chevron-left';
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import ChevronUp from '@lucide/svelte/icons/chevron-up';
	import ExternalLink from '@lucide/svelte/icons/external-link';
	import Download from '@lucide/svelte/icons/download';
	import ImageOff from '@lucide/svelte/icons/image-off';
	import ListTree from '@lucide/svelte/icons/list-tree';
	import Reply from '@lucide/svelte/icons/reply';
	import Send from '@lucide/svelte/icons/send';
	import Paperclip from '@lucide/svelte/icons/paperclip';
	import FileIcon from '@lucide/svelte/icons/file';
	import Film from '@lucide/svelte/icons/film';
	import PenLine from '@lucide/svelte/icons/pen-line';
	import Pin from '@lucide/svelte/icons/pin';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import X from '@lucide/svelte/icons/x';
	import { mediaNode, toAdf, toPm, type Adf, type Pm } from '#lib/shared/jira/adf.ts';
	import { Editor, html } from '#lib/shared/components/editor/index.ts';
	import { fileUrl } from '#lib/shared/components/editor/schema.ts';
	import { arrange, change, editor, quiet, sig, type Editor as Kind, type Opt, type Row } from '#lib/shared/jira/fields.ts';
	import { wiki } from '#lib/shared/jira/wiki.ts';
	import { dur, rest, secs, type Attachment, type Comment, type Issue, type Item, type LinkType, type Ref, type Rich, type User } from '#lib/shared/jira/api.ts';
	import { commentFeed, type CommentDraft } from '#lib/modules/issue/model/index.ts';
	import { assign, attach, comment, deleteComment, describe, detach, draftsFor, beginDraft, registerComposer, restoreDraft, editComment, editable, estimate, fieldMeta, findIssues, findPeople, findSprints, people, searchPeople, findTeams, issues, link, linkTypes, logWork, metaKey, mrs, mrUrl, open, prioritize, rename, retype, setField, setLabels, unlink, type Editable } from '#lib/modules/issue/model/index.ts';
	import { me } from '#lib/modules/session/model/index.ts';
	import { ago, color, day, rem, type Box } from '#lib/shared/helpers/ui.ts';
	import { CreateIssue } from '#lib/modules/issue/components/create-issue/index.ts';
	import { ImageViewer } from '#lib/modules/issue/components/image-viewer/index.ts';
	import { Picker } from '#lib/shared/components/picker/index.ts';
	import { Avatar } from '#lib/shared/components/avatar/index.ts';
	import { Resizer } from '#lib/shared/components/resizer/index.ts';
	import { JiraIcon } from '#lib/shared/components/jira-icon/index.ts';
	import { ProjectIcon } from '#lib/shared/components/project-icon/index.ts';
	import { StatusIcon } from '#lib/modules/issue/components/status-icon/index.ts';
	import { MrStatus } from '#lib/modules/issue/components/mr-status/index.ts';
	import { WebLinks } from '#lib/modules/issue/components/web-links/index.ts';
	import { RequestComposer } from '#lib/modules/issue/components/request-composer/index.ts';
	import { IssueControls } from '#lib/modules/issue/components/issue-controls/index.ts';
	import RelatedSection from './related-section.svelte';
	import { projectKind, requestAccess, requestAudiences, sameSession, sendCustomerDocument, type RequestAccess, type RequestAudience } from '#lib/modules/issue/model/index.ts';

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
	let requestComposer = $state<RequestComposer>();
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
	// Cloud's files through the proxy; Server/DC's only open with the browser signed in to Jira
	const url = (a: Attachment) => (rich ? fileUrl(a) : `${site}/secure/attachment/${a.id}/${encodeURIComponent(a.name)}`);
	const size = (n: number) => (n < 1e6 ? `${Math.max(1, Math.round(n / 1e3))} KB` : `${(n / 1e6).toFixed(1)} MB`);

	// the properties shown above the fields, as fields would read them: a twin field (same name, same value) stays out
	const own = $derived({
		Status: sig([{ text: issue.status.name }]),
		Priority: sig(issue.priority ? [{ text: issue.priority }] : []),
		Assignee: sig(issue.assignee ? [{ user: issue.assignee }] : []),
		Reporter: sig(issue.reporter ? [{ user: issue.reporter }] : []),
		Type: sig([{ text: issue.type }]),
		Labels: sig(issue.labels.map((text) => ({ text })))
	});
	const meta = $derived($fieldMeta[metaKey(issue)]);
	const fields = $derived(arrange(issue.props, meta, own, issue.status.cat, $pinned));
	const pin = (id: string) => pinned.set($pinned.includes(id) ? $pinned.filter((x) => x !== id) : [...$pinned, id]);
	let showMore = $state(false);
	const loaded = $derived(issue.description !== undefined);

	// the files' slider: its arrows show on hover, each only while there is more that way
	let slider = $state<HTMLElement>();
	let failedThumbnails = $state<Record<string, boolean>>({});
	let more = $state({ back: false, on: false });
	const edges = () => slider && (more = { back: slider.scrollLeft > 1, on: slider.scrollLeft + slider.clientWidth < slider.scrollWidth - 1 });
	const slide = (dir: 1 | -1) => slider?.scrollBy({ left: dir * slider.clientWidth, behavior: 'smooth' });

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

	const activity = $derived(commentFeed(issue.comments ?? [], $newest, $feed === 'activity' ? issue.history ?? [] : undefined));
	const done = $derived(issue.subtasks?.filter((s) => s.status.cat === 'done').length ?? 0);
	// links by how they relate: "blocks", "is blocked by", "relates to"
	const links = $derived(Object.entries(Object.groupBy(issue.links ?? [], (l) => l.label)));

	// the composer starts with what was left in it, here or in another tab
	const account = me.get();
	const kind = $derived(projectKind(issue));
	let access = $state<RequestAccess | 'checking'>('checking');
	let retry = $state(0);
	let hasRequestDraft = $state(false);
	const ordinary = $derived(kind === 'ordinary' || (kind === 'unknown' && access === 'ordinary'));
	function recoverAccess() {
		if (!ordinary && access === 'unknown' && !document.hidden && navigator.onLine) retry++;
	}
	$effect(() => {
		retry;
		if (kind === 'ordinary' || !account) return;
		access = 'checking';
		let active = true;
		requestAccess(untrack(() => issue), account).then((value) => {
			if (active && sameSession(account)) access = value;
		});
		return () => (active = false);
	});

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
		if (!c.id || c.pending || preparing || !sameSession(account)) return;
		const href = commentUrl(c);
		if (!ordinary) {
			const target = audienceOf(c);
			if (target && access === 'agent') requestComposer?.replyTo(target, href);
			return;
		}
		if (!allowed(c)) return;
		if (rich) {
			if (!root || !allowed(root)) return;
			parentId = root.id;
		} else {
			const prefix = `[In reply to this comment|${href}]\n`;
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

	// what Jira's edit screen lets change on this issue: nothing until it answers (offline: the issue is read-only)
	let can = $state<Record<string, Editable>>({});
	$effect(() => {
		editable(issue).then(
			(e) => (can = e),
			() => {}
		);
	});

	// editing a property: a picker under its value (choices, people, labels), or typed in its place (a date, a number, text)
	type What = { id: string; name: string; kind: Kind };
	type Picked = { opt?: Opt; user?: User | null; label?: string };
	let picking = $state<{ what: What; anchor: Box; owner: Element } | null>(null);
	let typing = $state<string | null>(null);
	let teams = $state<Opt[]>([]);

	function edit(el: Element, what: What) {
		if (what.kind === 'date' || what.kind === 'number' || what.kind === 'text') return void (typing = what.id);
		if (picking?.owner === el) return void (picking = null);
		picking = { what, anchor: el.getBoundingClientRect(), owner: el };
		// the last field's choices are not this one's; the cached ones come at once, Jira's after
		if (what.kind === 'team' || what.kind === 'sprint') teams = [];
		if (what.kind === 'team') findTeams(what.id, '', (r) => (teams = r)).then((r) => (teams = r), onerror);
		if (what.kind === 'sprint') findSprints(what.id, '', (r) => (teams = r)).then((r) => (teams = r), onerror);
	}
	const rowOf = (id: string) => [...fields.shown, ...fields.more].find((r) => r.id === id);
	/** The field's values as text: label names, option names. */
	const texts = (id: string): string[] =>
		id === 'labels' ? issue.labels : id === 'priority' ? [issue.priority ?? ''] : id === 'issuetype' ? [issue.type] : (rowOf(id)?.items ?? []).map((i) => i.text ?? '');

	const picker = $derived.by(() => {
		if (!picking) return null;
		const { id, name, kind } = picking.what;
		const now = texts(id);
		const choices = kind === 'team' || kind === 'sprint' ? teams : (can[id]?.options ?? []);
		const none = { id: '-', label: id === 'assignee' ? 'No assignee' : 'Empty', value: {} as Picked };
		if (kind === 'user') {
			const who = id === 'assignee' ? issue.assignee : rowOf(id)?.items[0]?.user;
			return { name, multi: false, current: [who?.id ?? '-'], options: [none, ...$people.map((u) => ({ id: u.id, label: u.name, value: { user: u } as Picked }))] };
		}
		if (kind === 'labels') {
			// the issue's and, for Jira's own labels, the ones other cached issues have
			const known = [...new Set([...now, ...(id === 'labels' ? Object.values($issues).flatMap((i) => i.labels) : [])])].sort();
			return { name, multi: true, current: now, options: known.map((l) => ({ id: l, label: l, value: { label: l } as Picked })) };
		}
		const options = choices.map((o) => ({ id: o.id, label: o.name, value: { opt: o } as Picked }));
		// a priority and a type can't be empty
		const empty = (kind === 'option' || kind === 'team' || kind === 'sprint') && id !== 'priority' && id !== 'issuetype';
		return { name, multi: kind === 'options', current: choices.filter((o) => now.includes(o.name)).map((o) => o.id), options: empty ? [none, ...options] : options };
	});

	function pick(v: Picked) {
		const { id, name, kind } = picking!.what;
		const set = (c: ReturnType<typeof change.option>) => setField(issue.key, id, name, c);
		const now = texts(id);
		let done: Promise<unknown>;
		if (kind === 'user') done = id === 'assignee' ? assign(issue.key, v.user ?? null) : set(change.user(v.user ?? null, rich));
		else if (kind === 'labels') {
			const next = now.includes(v.label!) ? now.filter((l) => l !== v.label) : [...now, v.label!];
			done = id === 'labels' ? setLabels(issue.key, next) : set(change.labels(next));
		} else if (kind === 'options') {
			const had = (can[id]?.options ?? []).filter((o) => now.includes(o.name));
			done = set(change.options(had.some((o) => o.id === v.opt!.id) ? had.filter((o) => o.id !== v.opt!.id) : [...had, v.opt!]));
		} else if (kind === 'team') done = set(change.team(v.opt ?? null));
		else if (kind === 'sprint') done = set(change.sprint(v.opt ?? null));
		else done = id === 'priority' ? prioritize(issue.key, v.opt!) : id === 'issuetype' ? retype(issue.key, v.opt!) : set(change.option(v.opt ?? null));
		done.catch(onerror);
	}

	/** A field typed in place: saved when it changed. */
	function typed(r: Row, kind: 'date' | 'number' | 'text', value: string) {
		if (typing !== r.id) return; // Esc left it
		typing = null;
		const c = change[kind](value);
		if (sig(c.items) !== sig(r.items)) setField(issue.key, r.id, r.name, c).catch(onerror);
	}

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

	/** Time typed: logged (Enter), or the estimate; nothing that isn't a duration. */
	function timed(kind: 'log' | 'estimate', value: string) {
		if (typing !== kind) return;
		typing = null;
		if (!value.trim()) return;
		const n = secs(value);
		if (!(n > 0)) return onerror(new Error(`“${value}” isn’t a duration: 1h 30m, 2d, 45m`));
		if (kind === 'log') logWork(issue.key, n).catch(onerror);
		else if (n !== issue.time?.estimate) estimate(issue.key, n).catch(onerror);
	}

	// The file belongs to the issue even when Jira supplied no media id for showing it inline.
	let fileInput = $state<HTMLInputElement>();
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
	// a property's value keeps to one line, scrolling sideways, as Linear's; all of it, wrapped, while it is edited or
	// has the keyboard's focus (`unfold` in app.css)
	const line = 'shrink-0 whitespace-nowrap unfolded:shrink unfolded:whitespace-normal';
	const ONE = 'flex-nowrap overflow-x-auto [scrollbar-width:none] unfold:flex-wrap';
	// a date field's value is a day; a datetime's has a time too
	const when = (at: string) => (at.length <= 10 ? new Date(`${at}T00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : day(at));
</script>

{#snippet prop(label: string)}
	<dt class="flex min-h-row items-center truncate text-small text-text-muted {LABEL}" title={label}>{label}</dt>
{/snippet}

<!-- one value of any field, by what it is -->
{#snippet item(i: Item, many: boolean)}
	{#if i.user}
		<span class="flex items-center gap-1.5 {line}"><Avatar user={i.user} /><span>{i.user.name}</span></span>
	{:else if i.key}
		<button class="text-link hover:underline {line}" onclick={(e) => (e.stopPropagation(), onopen(i.key!))}>{i.key}</button>
	{:else if i.at}
		<span class="{line}" title={new Date(i.at).toLocaleString()}>{when(i.at)}</span>
	{:else if i.href}
		{@const mr = mrUrl(i.href)}
		<span class="flex items-center gap-x-2 gap-y-0.5 unfolded:flex-wrap {line}">
			<!-- a GitLab merge request GitLab told about: its own line (MrStatus); else the link, and what GitLab needs -->
			{#if !(mr && $mrs[mr] && 'state' in $mrs[mr])}<a class="text-link hover:underline unfolded:break-all" href={i.href} target="_blank" rel="noreferrer" title={i.href} onclick={(e) => e.stopPropagation()}>{i.href.replace(/^https?:\/\/(www\.)?/, '')}</a>{/if}
			{#if mr}<MrStatus url={mr} issue={issue.key} />{/if}
		</span>
	{:else if many}
		<span class="flex items-center gap-1 rounded-xl border px-2 text-tiny leading-5 text-text-muted {line} unfolded:max-w-full unfolded:break-words">{#if i.icon}<JiraIcon url={i.icon} title="" />{/if}{i.text}</span>
	{:else if i.icon}
		<span class="flex items-center gap-1.5 {line}"><JiraIcon url={i.icon} title="" /><span class="break-words">{i.text}</span></span>
	{:else}
		<span class="break-words {line}">{i.text}</span>
	{/if}
{/snippet}

<!-- a property's value as a button that edits it; plain where Jira's edit screen doesn't have the field -->
{#snippet value(what: What | null, content: import('svelte').Snippet)}
	{#if what && can[what.id]}
		<!-- a div: its content may hold links of its own -->
		<div
			data-value class="-ml-2 flex min-h-control min-w-0 flex-1 cursor-pointer items-center gap-x-2 gap-y-1 rounded-md px-2 py-0.5 text-text hover:bg-hover {ONE}"
			data-open={picking?.what.id === what.id || undefined}
			role="button"
			tabindex="0"
			data-edit={what.id}
			onfocusout={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && e.currentTarget.scrollTo({ left: 0 })}
			title="Change {what.name.toLowerCase()}"
			onclick={(e) => edit(e.currentTarget, what)}
			onkeydown={(e) => e.key === 'Enter' && e.target === e.currentTarget && edit(e.currentTarget, what)}
		>
			{@render content()}
		</div>
	{:else}
		<div data-value class="flex min-w-0 flex-1 items-center gap-x-2 gap-y-1 py-0.5 text-text {ONE}">{@render content()}</div>
	{/if}
{/snippet}

{#snippet field(r: Row)}
	{@const kind = editor(r.schema)}
	{@const on = $pinned.includes(r.id)}
	<dt class="group/pin flex min-h-row min-w-0 items-center gap-1 text-small text-text-muted {LABEL}">
		<span class="truncate" title={r.name}>{r.name}</span>
		{#if !on && meta?.pinned?.includes(r.id)}
			<!-- pinned in Jira's issue view: unpinned there, not here -->
			<span class="grid size-5 shrink-0 place-items-center text-text-faint" title="Pinned in Jira" aria-label="Pinned in Jira"><Pin class="size-3 fill-current" /></span>
		{:else}
			<button
				class="grid size-5 shrink-0 place-items-center rounded text-text-faint hover:bg-hover hover:text-text focus-visible:opacity-100 {on ? '' : 'opacity-0 group-hover/pin:opacity-100 pointer-coarse:opacity-100'}"
				aria-label={on ? `Unpin ${r.name}` : `Pin ${r.name}`}
				title={on ? 'Unpin and show only when the space uses this field' : 'Pin to always show it here'}
				onclick={() => pin(r.id)}><Pin class="size-3 {on ? 'fill-current' : ''}" /></button
			>
		{/if}
	</dt>
	<dd class="flex min-h-row min-w-0 items-center">
		{#if typing === r.id && (kind === 'date' || kind === 'number' || kind === 'text')}
			<!-- svelte-ignore a11y_autofocus -->
			<input
				class="-ml-2 h-control w-full min-w-0 rounded-md border bg-card px-2 text-text"
				type={kind}
				step="any"
				aria-label={r.name}
				autofocus
				value={kind === 'date' ? (r.items[0]?.at?.slice(0, 10) ?? '') : (r.items[0]?.text ?? '')}
				onblur={(e) => typed(r, kind, e.currentTarget.value)}
				onkeydown={(e) => (e.key === 'Enter' ? e.currentTarget.blur() : e.key === 'Escape' && (typing = null))}
			/>
		{:else}
			{#snippet items()}{#each r.items as i, n (n)}{@render item(i, r.items.length > 1)}{:else}<span class="text-text-faint">{kind && can[r.id] ? `Set ${r.name.toLowerCase()}` : 'None'}</span>{/each}{/snippet}
			{@render value(kind && { id: r.id, name: r.name, kind }, items)}
		{/if}
	</dd>
{/snippet}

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

{#snippet basics()}
	{@render prop('Status')}
	<dd class="flex h-row min-w-0 items-center">
		<button class="-ml-2 flex h-control items-center gap-2 rounded-md px-2 text-text hover:bg-hover" data-status-button title="Change status (S)" onclick={(e) => onstatus(e.currentTarget, issue)}>
			<StatusIcon cat={issue.status.cat} name={issue.status.name} /><span class="truncate">{issue.status.name}</span>
		</button>
	</dd>
	{#if issue.priority || can.priority}
		{@render prop('Priority')}
		<dd class="flex min-h-row min-w-0 items-center">
			{#snippet priority()}{#if issue.priority}<JiraIcon url={issue.priorityIcon} title={issue.priority} /><span class="truncate">{issue.priority}</span>{:else}<span class="text-text-faint">Set priority</span>{/if}{/snippet}
			{@render value({ id: 'priority', name: 'Priority', kind: 'option' }, priority)}
		</dd>
	{/if}
	{@render prop('Assignee')}
	<dd class="flex min-h-row min-w-0 items-center">
		{#snippet assignee()}<Avatar user={issue.assignee} />{#if issue.assignee}<span class="truncate">{issue.assignee.name}</span>{:else}<span class="text-text-faint">{can.assignee ? 'Assign' : 'Unassigned'}</span>{/if}{/snippet}
		{@render value({ id: 'assignee', name: 'Assignee', kind: 'user' }, assignee)}
	</dd>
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

<svelte:window onfocus={recoverAccess} ononline={recoverAccess} />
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
				{#if compact}
					<dl class="flex flex-wrap items-center gap-x-1.5 gap-y-2 py-1 text-small [&>dt]:sr-only [&>dd]:h-chip [&>dd]:min-h-0 [&>dd]:max-w-full [&>dd]:rounded-full [&>dd]:border [&>dd]:bg-card [&>dd]:px-2 [&>dd>*]:min-w-0 [&>dd>*]:gap-x-1.5 [&>dd>*]:rounded-full [&>dd>[role=button]]:-mr-2 [&>dd>button]:-mr-2 pointer-coarse:[&>dd]:h-9 pointer-coarse:[&>dd>*]:min-h-11">
						{@render basics()}
					</dl>
				{/if}
				{#if !loaded}
					{@render skeleton(4)}
				{:else if description}
					<Editor class="-mx-2 rounded-md px-2 py-1" content={description} placeholder="Add description…" people={findPeople} upload={ordinary ? upload : undefined} onsave={(d) => describe(issue.key, toAdf(d)).then(() => true, (e) => (onerror(e), false))} />
				{:else if issue.description}
					<!-- Server/DC's wiki markup; wiki.ts escapes it and links only http(s) -->
					<div class="tiptap">{@html wiki(text(issue.description))}</div>
				{:else}
					<p class="text-text-faint">No description</p>
				{/if}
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

		<!-- properties: Jiro's own, then the fields the project actually uses; the rest folded under More. Beside the text when
		     there is room, narrow, the three most used are under the title -->
		<div class="relative px-5 @min-[48rem]:pt-6 @min-[48rem]:pb-3 @min-[48rem]:[grid-area:1/2/3/3]">
			<!-- the column's edge drags only where it is a column -->
			<Resizer bind:width={$propsWidth} min={13.75} max={30} initial={PROPS} edge="left" label="Resize properties" class="@max-[48rem]:hidden" />
			<dl class="mx-auto grid w-full max-w-[46rem] grid-cols-[6.5rem_minmax(0,1fr)] gap-x-2 max-md:grid-cols-1 border-t pt-3 @min-[48rem]:sticky @min-[48rem]:top-0 @min-[48rem]:border-t-0 @min-[48rem]:pt-0">
				{#if !compact}{@render basics()}{/if}
				{@render prop('Type')}
				<dd class="flex min-h-row min-w-0 items-center">
					{#snippet type()}<JiraIcon url={issue.typeIcon} title={issue.type} /><span class="truncate">{issue.type}</span>{/snippet}
					{@render value(can.issuetype?.options?.length ? { id: 'issuetype', name: 'Type', kind: 'option' } : null, type)}
				</dd>
				{#if issue.labels.length || can.labels}
					{@render prop('Labels')}
					<dd class="flex min-h-row min-w-0 items-center">
						{#snippet labels()}{#each issue.labels as l (l)}<span class="flex items-center gap-1.5 rounded-full border px-2 text-tiny leading-5 text-text-muted {line}"><span class="size-1.5 shrink-0 rounded-full" style:background={color(l)}></span>{l}</span>{:else}<span class="text-text-faint">Add label</span>{/each}{/snippet}
						{@render value({ id: 'labels', name: 'Labels', kind: 'labels' }, labels)}
					</dd>
				{/if}
				{#if issue.time}
					{@const t = issue.time}
					{@render prop('Time')}
					<dd class="flex min-h-row min-w-0 items-center">
						{#if typing === 'log'}
							<!-- svelte-ignore a11y_autofocus -->
							<input class="-ml-2 h-control w-full min-w-0 rounded-md border bg-card px-2 text-text" aria-label="Log time" placeholder="Log time: 1h 30m" autofocus onblur={(e) => timed('log', e.currentTarget.value)} onkeydown={(e) => (e.key === 'Enter' ? e.currentTarget.blur() : e.key === 'Escape' && (typing = null))} />
						{:else}
							<button class="-ml-2 flex h-control min-w-0 items-center gap-2 rounded-md px-2 text-left hover:bg-hover" data-edit="time" title="Log time (T)" onclick={() => (typing = 'log')}>
								{#if t.spent}
									<span class="truncate text-text">{dur(t.spent)} logged{#if t.remaining} <span class="text-text-muted">· {dur(t.remaining)} left</span>{/if}</span>
									{#if t.estimate}<span class="h-1 w-10 shrink-0 overflow-hidden rounded-full bg-hover"><span class="block h-full {t.spent > t.estimate ? 'bg-danger' : 'bg-accent'}" style:width="{Math.min(100, (t.spent / t.estimate) * 100)}%"></span></span>{/if}
								{:else}<span class="text-text-faint">Log time</span>{/if}
							</button>
						{/if}
					</dd>
					{#if can.timetracking || t.estimate}
						{@render prop('Estimate')}
						<dd class="flex min-h-row min-w-0 items-center">
							{#if typing === 'estimate'}
								<!-- svelte-ignore a11y_autofocus -->
								<input class="-ml-2 h-control w-full min-w-0 rounded-md border bg-card px-2 text-text" aria-label="Estimate" placeholder="2d 4h" value={t.estimate ? dur(t.estimate) : ''} autofocus onblur={(e) => timed('estimate', e.currentTarget.value)} onkeydown={(e) => (e.key === 'Enter' ? e.currentTarget.blur() : e.key === 'Escape' && (typing = null))} />
							{:else if can.timetracking}
								<button class="-ml-2 flex h-control items-center rounded-md px-2 hover:bg-hover" onclick={() => (typing = 'estimate')}>{#if t.estimate}<span class="text-text">{dur(t.estimate)}</span>{:else}<span class="text-text-faint">Set estimate</span>{/if}</button>
							{:else}
								<span class="text-text">{dur(t.estimate)}</span>
							{/if}
						</dd>
					{/if}
				{/if}
				{#each fields.shown as r (r.id)}{@render field(r)}{/each}
				{@render prop('Reporter')}
				<dd class="flex h-row min-w-0 items-center gap-2 text-text"><Avatar user={issue.reporter} /><span class="truncate">{issue.reporter?.name ?? '—'}</span></dd>
				{@render prop('Created')}
				<dd class="flex h-row items-center text-text-muted" title={new Date(issue.created).toLocaleString()}>{ago(issue.created)}</dd>
				{@render prop('Updated')}
				<dd class="flex h-row items-center text-text-muted" title={new Date(issue.updated).toLocaleString()}>{ago(issue.updated)}</dd>
				{#if fields.more.length}
					<button class="col-span-full mt-2 flex h-control items-center gap-1.5 justify-self-start rounded-md px-2 -ml-2 text-control text-text-muted hover:bg-hover hover:text-text" aria-expanded={showMore} onclick={() => (showMore = !showMore)}>
						<ChevronDown class="size-icon-sm transition-transform {showMore ? 'rotate-180' : ''}" />
						{showMore ? 'Less' : `More fields · ${fields.more.length}`}
					</button>
					{#if showMore}{#each fields.more as r (r.id)}{@render field(r)}{/each}{/if}
				{/if}
			</dl>
		</div>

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
						<RequestComposer bind:this={requestComposer} {issue} {account} {onerror} newest={$newest} bind:form={reply} bind:hasDraft={hasRequestDraft} />
					{:else if access === 'checking'}
						<p class="text-small text-text-muted">Checking comment access…</p>
					{:else}
						<div class="flex flex-wrap items-center gap-2 text-small text-text-muted" role="status">
							{access === 'denied' ? 'No agent access to this request.' : 'Could not verify comment access.'}
							<button class="min-h-control rounded-md border px-2 hover:bg-hover pointer-coarse:min-h-11" onclick={() => { retry++; void open(issue.key); }}>Retry</button>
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
										<div class="rounded-md border px-1 ring-within"><Editor class="min-h-12" content={editing.initial} bind:doc={editing.doc} bind:uploading={editUploads} people={findPeople} upload={ordinary ? upload : undefined} onsubmit={saveEdit} /></div>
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
								{@const canReply = c.id && !c.pending && (ordinary ? allowed(c) && (!rich || allowed(e.root)) : access === 'agent' && audienceOf(c))}
								{#if long(c.id) || canReply}
									<div class="-my-1 flex items-center justify-between gap-2 text-small text-text-muted">
										{#if canReply}
											<button class="-ml-1.5 flex min-h-control items-center gap-1.5 rounded-md px-1.5 hover:bg-hover hover:text-text pointer-coarse:min-h-11"
												title={ordinary ? rich ? 'Reply in this thread' : 'Reply with a link to this comment' : undefined} disabled={preparing} onclick={() => replyTo(c, e.root)}>
												<Reply class="size-icon-sm" />{ordinary ? 'Reply' : audienceOf(c) === 'public' ? 'Write customer reply' : 'Add internal note'}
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
	</div>
	{#if compact && !editing && reply && showReplyLink}
		<div class="shrink-0 border-t px-3 pt-1 pb-[calc(var(--page-bottom)+0.25rem)] group-has-[[contenteditable=true]:focus,textarea:focus,[aria-label=Formatting]:focus-within]/detail:hidden">
			<button class="flex min-h-11 w-full items-center gap-2 rounded-md px-2 text-left text-text-muted hover:bg-hover" onclick={focusReply}>
				<MessageSquare class="size-icon-sm" />{(ordinary ? hasComment : hasRequestDraft) ? 'Continue draft' : 'Add a comment…'}
			</button>
		</div>
	{/if}
</aside>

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
				<Editor class="min-h-control px-1 [&_.tiptap]:py-1 pointer-coarse:[&_.tiptap]:py-2.5" content={back} bind:doc bind:uploading={replyUploads} people={findPeople} {upload} placeholder="Leave a comment…" onsubmit={send} {submit} />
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

{#if picking && picker}
	{@const kind = picking.what.kind}
	<Picker
		anchor={picking.anchor}
		owner={picking.owner}
		multi={picker.multi}
		options={picker.options}
		current={picker.current}
		placeholder="{picker.name}…"
		create={kind === 'labels' ? (q) => ({ id: q, label: `Add “${q.replace(/\s+/g, '-')}”`, value: { label: q.replace(/\s+/g, '-') } }) : undefined}
		onquery={kind === 'user'
			? searchPeople
			: kind === 'team'
				? (q) => findTeams(picking!.what.id, q, (r) => (teams = r)).then((r) => (teams = r), onerror)
				: kind === 'sprint'
					? (q) => findSprints(picking!.what.id, q).then((r) => (teams = r), onerror)
					: undefined}
		onpick={pick}
		onclose={() => (picking = null)}
	>
		{#snippet icon(v: Picked)}
			{#if v.user}<Avatar user={v.user} />{:else if v.opt?.icon}<JiraIcon url={v.opt.icon} title="" />{:else if kind === 'team' && v.opt}<UsersRound class="size-icon shrink-0 text-text-faint" />{/if}
		{/snippet}
	</Picker>
{/if}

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
