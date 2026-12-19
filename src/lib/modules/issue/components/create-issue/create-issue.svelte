<script lang="ts" module>
	import type { Me } from '#lib/shared/jira/api.ts';

	// A successful create can be more recent than the last issue opened (Create more).
	// Keep that hint and the last type per space with the current login only.
	const last = new WeakMap<Me, { project: string; opened?: string; types: Map<string, string> }>();
</script>

<script lang="ts">
	import { tick } from 'svelte';
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import Shapes from '@lucide/svelte/icons/shapes';
	import UserPlus from '@lucide/svelte/icons/user-plus';
	import { toAdf, type Pm } from '#lib/shared/jira/adf.ts';
	import type { Box } from '#lib/shared/helpers/ui.ts';
	import type { User } from '#lib/shared/jira/api.ts';
	import { Avatar } from '#lib/shared/components/avatar/index.ts';
	import { JiraIcon } from '#lib/shared/components/jira-icon/index.ts';
	import { ProjectIcon } from '#lib/shared/components/project-icon/index.ts';
	import { Picker } from '#lib/shared/components/picker/index.ts';
	import { Editor } from '#lib/shared/components/editor/index.ts';
	import { change, type Opt } from '#lib/shared/jira/fields.ts';
	import { create, createFields, findPeople, issues, issueTypes, people, sameSession, searchPeople, seen, type ScreenField } from '#lib/modules/issue/model/index.ts';
	import { FieldForm } from '#lib/modules/issue/components/field-form/index.ts';
	import { me } from '#lib/modules/session/model/index.ts';
	import { catalog, loadCatalog, projects } from '#lib/modules/views/model/index.ts';

	let {
		project: wanted,
		into,
		parent,
		onclose,
		oncreated
	}: {
		/** The project to start in: the view's or the open issue's. */ project?: string;
		/** The board column it goes to once created, to say so. */ into?: string;
		/** A sub-issue of this one: in its project, a sub-task type first. */ parent?: string;
		onclose: () => void;
		oncreated: (key: string, more: boolean) => void;
	} = $props();

	const OWN = ['project', 'issuetype', 'summary', 'description', 'parent', 'assignee', 'priority', 'labels'];

	const rich = $derived($me?.kind === 'cloud');
	const touch = matchMedia('(pointer: coarse)').matches;
	let dialog = $state<HTMLDialogElement>();
	const owner = me.get();
	const previous = owner && last.get(owner);
	const recent = () => Object.keys(seen.get()).findLast((k) => issues.get()[k]?.project.key);
	const opened = recent();
	const hint = previous && previous.opened === opened ? previous.project : opened && issues.get()[opened].project.key;
	// svelte-ignore state_referenced_locally
	let project = $state((parent && $issues[parent]?.project.key) || wanted || hint || '');
	let types = $state<Opt[]>([]);
	let type = $state('');
	let summary = $state('');
	let doc = $state<Pm>();
	let draft = $state('');
	let fields = $state<Record<string, ScreenField>>({});
	let others = $state<ReturnType<typeof FieldForm>>();
	let extra = $state<ReturnType<typeof FieldForm>>();
	// Assignee, priority, labels: set as the issue page sets them, by pickers, when the create screen has them
	let assignee = $state<User | null>(null);
	let priority = $state<Opt | null>(null);
	let labels = $state<string[]>([]);
	type Property = 'space' | 'type' | 'assignee' | 'priority' | 'labels';
	let picking = $state<{ what: Property; anchor: Box; owner: HTMLButtonElement } | null>(null);
	const pick = (what: Property, e: MouseEvent) => {
		const el = e.currentTarget as HTMLButtonElement;
		if (what === 'space') void loadCatalog();
		picking = picking?.owner === el ? null : { what, anchor: el.getBoundingClientRect(), owner: el };
	};
	function closePicker() {
		picking?.owner.focus({ preventScroll: true });
		picking = null;
	}
	// The cached spaces first, then Search's catalog (including spaces with no issue cached yet).
	const spaces = $derived.by(() => {
		const byKey = new Map<string, Opt>();
		for (const p of $projects) {
			const id = p.id.slice(2);
			byKey.set(id, { id, name: p.name, icon: p.avatar });
		}
		for (const p of $catalog?.projects ?? []) {
			if (!byKey.has(p.key)) byKey.set(p.key, { id: p.key, name: p.name, icon: p.avatar });
		}
		if (project && !byKey.has(project)) byKey.set(project, { id: project, name: project });
		return [...byKey.values()];
	});
	const spaceLabel = (s: Opt) => s.name === s.id ? s.name : `${s.name} (${s.id})`;
	const space = $derived(spaces.find((s) => s.id === project));
	const selectedType = $derived(types.find((t) => t.id === type));
	const icons = $derived(new Map(Object.values($issues).map((i) => [i.type, i.typeIcon])));
	const toggleLabel = (l: string) => (labels = labels.includes(l) ? labels.filter((x) => x !== l) : [...labels, l]);
	const knownLabels = $derived([...new Set([...labels, ...Object.values($issues).flatMap((i) => i.labels)])].sort());
	let error = $state('');
	let busy = $state(false);
	let more = $state(false);
	let created = $state('');
	let title: HTMLInputElement;
	let content: HTMLDivElement;
	let form: HTMLFormElement;
	let loading = $state(false);
	const defaultPriority = () => fields.priority?.options?.find((o) => o.name === 'Medium' || o.name === 'Normal') ?? null;

	const additional = $derived(Object.entries(fields).filter(([id]) => !OWN.includes(id)));
	const required = $derived(additional.filter(([, f]) => f.required));
	const optional = $derived(additional.filter(([, f]) => !f.required));

	$effect(() => {
		dialog?.showModal();
	});
	// Safari can pan the visual viewport as well as shrink it when the keyboard opens.
	$effect(() => {
		const el = dialog;
		const viewport = window.visualViewport;
		if (!el || !viewport) return;
		const fit = () => {
			el.style.setProperty('--visible-top', viewport.offsetTop + 'px');
			el.style.setProperty('--visible-height', viewport.height + 'px');
		};
		fit();
		viewport.addEventListener('resize', fit);
		viewport.addEventListener('scroll', fit);
		return () => {
			viewport.removeEventListener('resize', fit);
			viewport.removeEventListener('scroll', fit);
		};
	});
	$effect(() => {
		if (!project) project = $projects[0]?.id.slice(2) ?? '';
	});
	// the project's issue types, the last one used there first
	$effect(() => {
		const p = project;
		if (!p) return;
		let current = true;
		types = [];
		assignee = null;
		labels = [];
		type = '';
		error = '';
		issueTypes(p, !!parent).then(
			(t) => {
				if (!current) return;
				types = t;
				// a sub-issue: the first type, a sub-task one
				type = (parent ? undefined : t.find((x) => x.id === previous?.types.get(p))?.id) ?? t[0]?.id ?? '';
			},
			(e) => { if (current) error = e.message; }
		);
		return () => { current = false; };
	});
	$effect(() => {
		const [p, t] = [project, type];
		fields = {};
		priority = null;
		loading = !!p && !!t;
		if (!p || !t) return;
		let current = true;
		createFields(p, t).then(
			(f) => {
				if (!current) return;
				fields = f;
				priority = defaultPriority();
			},
			() => { /* Jira still validates on submit if the metadata is unavailable. */ }
		).finally(() => { if (current) loading = false; });
		return () => { current = false; };
	});

	async function submit(e?: Event) {
		e?.preventDefault();
		if (busy || loading || !summary.trim() || !project || !type || !sameSession(owner) || !form.reportValidity()) return;
		const missing = others?.missing();
		if (missing) {
			error = 'Complete ' + missing + ' to continue.';
			return;
		}
		const body: Record<string, unknown> = { project: { key: project }, issuetype: { id: type }, summary: summary.trim() };
		const description = rich ? (doc ? toAdf(doc) : null) : draft.trim();
		if (description) body.description = description;
		if (parent) body.parent = { key: parent };
		if (assignee && fields.assignee) body.assignee = change.user(assignee, rich).body;
		if (priority && fields.priority) body.priority = { id: priority.id };
		if (labels.length && fields.labels) body.labels = labels;
		Object.assign(body, others?.body(), extra?.body());
		// On touch the keyboard can only follow focus within the original gesture. Keep the
		// title focusable while waiting for Jira, and keep the draft intact on failure.
		if (touch && more) title.focus({ preventScroll: true });
		busy = true;
		error = '';
		let key: string;
		try {
			key = await create(body);
		} catch (e) {
			error = (e as Error).message;
			return;
		} finally {
			busy = false;
		}
		if (!sameSession(owner)) return;
		const remembered = previous?.types ?? new Map<string, string>();
		if (!parent) remembered.set(project, type);
		last.set(owner, { project, opened: recent(), types: remembered });
		oncreated(key, more);
		if (!more) return dialog?.close();

		// Keep the project, type and parent. A previous issue's body and fields are never submitted twice.
		summary = draft = '';
		doc = undefined;
		labels = [];
		assignee = null;
		priority = defaultPriority();
		created = key;
		await tick();
		title.focus({ preventScroll: true });
		content.scrollTop = 0;
	}

	const keepFocus = (e: MouseEvent) => { if (touch) e.preventDefault(); };
	const control = 'flex min-w-0 max-w-[45%] h-control items-center gap-1.5 rounded-md border bg-card px-2 text-control text-text enabled:hover:bg-hover aria-expanded:bg-accent-tint pointer-coarse:min-h-11 max-md:max-w-none';
</script>

{#snippet typeIcon(t: Opt | undefined)}
	{@const url = t?.icon || (t && icons.get(t.name))}
	{#if url}
		{#key url}<JiraIcon {url} title="" />{/key}
	{:else}
		<Shapes class="size-icon-sm shrink-0 text-text-muted" />
	{/if}
{/snippet}

<dialog
	bind:this={dialog}
	class="m-auto w-170 max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-xl border bg-surface p-0 max-md:m-0 max-md:w-full max-md:max-w-none max-md:rounded-none max-md:border-0 text-text shadow-2xl backdrop:bg-black/30 open:flex"
	aria-label="New issue"
	{onclose}
	oncancel={(e) => { if (busy) e.preventDefault(); }}
>
	<form bind:this={form} aria-busy={busy} class="flex min-h-0 flex-1 flex-col" onsubmit={submit}>
		<div inert={busy} class="flex shrink-0 items-center gap-2 px-4 pt-3 max-md:flex-wrap">
			<h2 class="mr-auto truncate text-ui font-semibold max-md:w-full">
				New issue{#if parent}<span class="font-normal text-text-muted"> · Sub-issue of {parent}</span>{:else if into}{' '}in <span class="text-text-muted">{into}</span>{/if}
			</h2>
			<button type="button" class="{control} max-md:flex-[1.25]" aria-label={space ? 'Space, ' + spaceLabel(space) : 'Space'} disabled={!!parent}
				aria-haspopup="dialog" aria-expanded={picking?.what === 'space'} onclick={(e) => pick('space', e)}>
				{#key project}<ProjectIcon name={space?.name ?? project} avatar={space?.icon} />{/key}
				<span class="truncate">{space?.name ?? 'Space'}</span>
				{#if !parent}<ChevronDown class="ml-auto size-3 shrink-0 text-text-faint" />{/if}
			</button>
			<button type="button" class="{control} max-md:flex-1" aria-label={selectedType ? 'Type, ' + selectedType.name : 'Type'} disabled={!types.length}
				aria-haspopup="dialog" aria-expanded={picking?.what === 'type'} onclick={(e) => pick('type', e)}>
				{@render typeIcon(selectedType)}
				<span class="truncate">{selectedType?.name ?? 'Type'}</span>
				<ChevronDown class="ml-auto size-3 shrink-0 text-text-faint" />
			</button>
		</div>
		<div bind:this={content} class="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-4 py-3">
			<!-- svelte-ignore a11y_autofocus -->
			<input bind:this={title} class="shrink-0 bg-transparent py-1 text-[1.125rem] font-medium outline-none placeholder:text-text-faint" placeholder="Issue title" aria-label="Title" autofocus bind:value={summary} required aria-readonly={busy} onbeforeinput={(e) => busy && e.preventDefault()} onkeydown={(e) => !e.isComposing && e.key === 'Enter' && (e.preventDefault(), (e.metaKey || e.ctrlKey) && submit())} />
			<div inert={busy} class="flex shrink-0 flex-col gap-1">
				{#key created}
					{#if rich}
						<Editor class="min-h-24 py-1" content={{ type: 'doc', content: [{ type: 'paragraph' }] }} bind:doc people={findPeople} placeholder="Add description…" onsubmit={submit} />
					{:else}
						<textarea
							class="field-sizing-content min-h-24 resize-none bg-transparent py-1 outline-none placeholder:text-text-faint"
							placeholder="Add description…"
							aria-label="Description"
							bind:value={draft}
							onkeydown={(e) => !e.isComposing && e.key === 'Enter' && (e.metaKey || e.ctrlKey) && submit(e)}
						></textarea>
					{/if}
				{/key}
				{#if fields.assignee || fields.priority || fields.labels}
					<!-- Linear's chips under the text: each a picker -->
					<div class="mt-1 flex flex-wrap gap-1.5">
						{#if fields.assignee}
							<button type="button" class="flex h-control max-w-full items-center gap-1.5 rounded-md border px-2 text-control hover:bg-hover pointer-coarse:min-h-11" onclick={(e) => pick('assignee', e)}>
								{#if assignee}<Avatar user={assignee} />{:else}<UserPlus class="size-icon-sm shrink-0 text-text-muted" />{/if}
								<span class="truncate">{assignee?.name ?? 'Assignee'}</span>
							</button>
						{/if}
						{#if fields.priority}
							<button type="button" class="flex h-control items-center gap-1.5 rounded-md border px-2 text-control hover:bg-hover pointer-coarse:min-h-11" onclick={(e) => pick('priority', e)}>
								{#if priority}<JiraIcon url={priority.icon} title="" />{/if}{priority?.name ?? 'Priority'}
							</button>
						{/if}
						{#if fields.labels}
							<button type="button" class="flex h-control max-w-full items-center gap-1.5 rounded-md border px-2 text-control hover:bg-hover pointer-coarse:min-h-11" onclick={(e) => pick('labels', e)}>
								<span class="truncate">{labels.length ? labels.join(', ') : 'Labels'}</span>
							</button>
						{/if}
					</div>
				{/if}
				{#key [project, type, created].join('/')}
					{#if required.length}
						<FieldForm bind:this={others} fields={required} documents={rich} prefix="new" class="mt-2 border-t pt-3" />
					{/if}
					{#if optional.length}
						<details class="mt-2 border-t">
							<summary class="cursor-pointer py-2 text-small font-medium text-text-muted pointer-coarse:min-h-11">More fields ({optional.length})</summary>
							<FieldForm bind:this={extra} fields={optional} documents={rich} prefix="new" />
						</details>
					{/if}
				{/key}
			</div>
		</div>
		<!-- On touch, keep actions above the keyboard even when the display unfolds. -->
		<div class="flex shrink-0 flex-col border-t px-4 py-2.5 max-md:order-first max-md:border-t-0 max-md:border-b max-md:py-1 pointer-coarse:order-first pointer-coarse:border-t-0 pointer-coarse:border-b pointer-coarse:py-1">
			{#if error}<p class="max-h-20 overflow-y-auto text-small break-words text-danger pointer-coarse:order-last" role="alert">{error}</p>
			{:else if created}<p class="text-small text-text-muted pointer-coarse:order-last" role="status">{created} created</p>{/if}
			<div class="flex items-center justify-between gap-2">
				<label class="mr-auto flex cursor-pointer items-center gap-1.5 text-small text-text-muted pointer-coarse:min-h-11 max-md:mr-0">
					<input type="checkbox" class="size-4 accent-accent" bind:checked={more} disabled={busy} onmousedown={keepFocus} />Create more
				</label>
				<button type="button" disabled={busy} class="h-control rounded-md border px-3 hover:bg-hover pointer-coarse:min-h-11 max-md:order-first max-md:-ml-3 max-md:border-0 max-md:text-text-muted" onclick={onclose}>Cancel</button>
				<button class="h-control shrink-0 rounded-md bg-accent px-3 text-on-accent hover:opacity-90 disabled:opacity-50 pointer-coarse:min-h-11 max-md:px-2" disabled={busy || loading || !summary.trim() || !type} title="⌘↩"
					onmousedown={keepFocus} aria-label={busy ? 'Creating…' : 'Create issue'}>{busy ? 'Creating…' : 'Create'}</button>
			</div>
		</div>
	</form>

	<!-- inside the dialog: a modal one makes the rest of the page inert -->
	{#if picking?.what === 'space'}
		<Picker anchor={picking.anchor} owner={picking.owner} current={project} placeholder="Space…"
			options={spaces.map((s) => ({ id: s.id, label: spaceLabel(s), value: s }))} onpick={(s: Opt) => (project = s.id)} onclose={closePicker}>
			{#snippet icon(s: Opt)}<ProjectIcon name={s.name} avatar={s.icon} />{/snippet}
		</Picker>
	{:else if picking?.what === 'type'}
		<Picker anchor={picking.anchor} owner={picking.owner} current={type} placeholder="Type…"
			options={types.map((t) => ({ id: t.id, label: t.name, value: t }))} onpick={(t: Opt) => (type = t.id)} onclose={closePicker}>
			{#snippet icon(t: Opt)}{@render typeIcon(t)}{/snippet}
		</Picker>
	{:else if picking?.what === 'assignee'}
		<Picker
			anchor={picking.anchor}
			owner={picking.owner}
			current={assignee?.id ?? '-'}
			options={[{ id: '-', label: 'No assignee', value: null as User | null }, ...$people.map((u) => ({ id: u.id, label: u.name, value: u as User | null }))]}
			placeholder="Assign to…"
			onquery={searchPeople}
			onpick={(u: User | null) => (assignee = u)}
			onclose={() => (picking = null)}
		>
			{#snippet icon(u: User | null)}<Avatar user={u} />{/snippet}
		</Picker>
	{:else if picking?.what === 'priority'}
		<Picker anchor={picking.anchor} owner={picking.owner} current={priority?.id} options={(fields.priority?.options ?? []).map((o) => ({ id: o.id, label: o.name, value: o }))} placeholder="Priority…" onpick={(o: Opt) => (priority = o)} onclose={() => (picking = null)}>
			{#snippet icon(o: Opt)}<JiraIcon url={o.icon} title="" />{/snippet}
		</Picker>
	{:else if picking?.what === 'labels'}
		<Picker
			anchor={picking.anchor}
			owner={picking.owner}
			multi
			current={labels}
			options={knownLabels.map((l) => ({ id: l, label: l, value: l }))}
			placeholder="Labels…"
			create={(q) => ({ id: q, label: `Add “${q.replace(/\s+/g, '-')}”`, value: q.replace(/\s+/g, '-') })}
			onpick={(l: string) => toggleLabel(l)}
			onclose={() => (picking = null)}
		/>
	{/if}
</dialog>

<style>
	dialog {
		top: var(--visible-top, 0px);
		margin-top: calc(var(--visible-height, 100vh) * 0.1);
		max-height: calc(var(--visible-height, 100vh) * 0.8);
	}
	@media (min-width: 768px) and (pointer: coarse) {
		dialog {
			margin-top: calc(var(--action-inset-top) + 0.5rem);
			max-height: calc(var(--visible-height, 100dvh) - var(--action-inset-top) - var(--safe-area-bottom) - 1rem);
		}
	}
	@media (max-width: 767px) {
		dialog {
			margin-top: 0;
			height: var(--visible-height, 100dvh);
			max-height: none;
			padding: var(--action-inset-top) var(--action-inset-right) var(--safe-area-bottom) var(--safe-area-left);
		}
	}
</style>
