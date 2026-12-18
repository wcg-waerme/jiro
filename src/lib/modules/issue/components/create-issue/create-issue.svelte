<script lang="ts" module>
	import { kept } from '#lib/shared/helpers/ui.ts';

	// what the last issue was created in: the project, and the type per project
	const lastProject = kept('create.project', '');
	const lastTypes = kept<Record<string, string>>('create.types', {});
</script>

<script lang="ts">
	import { tick } from 'svelte';
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import Shapes from '@lucide/svelte/icons/shapes';
	import { toAdf, type Pm } from '#lib/shared/jira/adf.ts';
	import type { Box } from '#lib/shared/helpers/ui.ts';
	import type { User } from '#lib/shared/jira/api.ts';
	import { Avatar } from '#lib/shared/components/avatar/index.ts';
	import { JiraIcon } from '#lib/shared/components/jira-icon/index.ts';
	import { ProjectIcon } from '#lib/shared/components/project-icon/index.ts';
	import { Picker } from '#lib/shared/components/picker/index.ts';
	import { Editor } from '#lib/shared/components/editor/index.ts';
	import { change, type Opt } from '#lib/shared/jira/fields.ts';
	import { create, createFields, findPeople, issues, issueTypes, people, searchPeople, type Editable } from '#lib/modules/issue/model/index.ts';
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

	// the fields this form has itself; the create screen's other required fields follow them
	const OWN = ['project', 'issuetype', 'summary', 'description', 'reporter', 'parent', 'assignee', 'priority', 'labels'];

	const rich = $derived($me?.kind === 'cloud');
	let dialog = $state<HTMLDialogElement>();
	// svelte-ignore state_referenced_locally
	let project = $state((parent && $issues[parent]?.project.key) || wanted || lastProject.get());
	let types = $state<Opt[]>([]);
	let type = $state('');
	let summary = $state('');
	let doc = $state<Pm>();
	let draft = $state('');
	let fields = $state<Record<string, Editable>>({});
	/** The create screen's other required fields, with their controls. */
	let others = $state<ReturnType<typeof FieldForm>>();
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
	let form: HTMLFormElement;
	let loading = $state(false);
	const defaultPriority = () => fields.priority?.options?.find((o) => o.name === 'Medium' || o.name === 'Normal') ?? null;

	const required = $derived(Object.entries(fields).filter(([id, f]) => f.required && !OWN.includes(id)));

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
		types = [];
		type = '';
		error = '';
		issueTypes(p, !!parent).then(
			(t) => {
				if (p !== project) return;
				types = t;
				// a sub-issue: the first type, a sub-task one
				type = (parent ? undefined : t.find((x) => x.id === lastTypes.get()[p])?.id) ?? t[0]?.id ?? '';
			},
			(e) => { if (p === project) error = e.message; }
		);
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
		if (busy || loading || !summary.trim() || !project || !type || !form.reportValidity()) return;
		const body: Record<string, unknown> = { project: { key: project }, issuetype: { id: type }, summary: summary.trim() };
		const description = rich ? (doc ? toAdf(doc) : null) : draft.trim();
		if (description) body.description = description;
		if (parent) body.parent = { key: parent };
		if (assignee && fields.assignee) body.assignee = change.user(assignee, rich).body;
		if (priority && fields.priority) body.priority = { id: priority.id };
		if (labels.length && fields.labels) body.labels = labels;
		Object.assign(body, others?.body());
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
		if (!parent) {
			lastProject.set(project);
			lastTypes.set({ ...lastTypes.get(), [project]: type });
		}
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
		title?.focus();
		title?.scrollIntoView({ block: 'nearest' });
	}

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
			<span class="ml-auto truncate text-small text-text-faint {parent || into ? 'max-md:w-full' : 'max-md:hidden'}">{#if parent}Sub-issue of <span class="text-text-muted">{parent}</span>{:else}New issue{#if into}{' '}in <span class="text-text-muted">{into}</span>{/if}{/if}</span>
		</div>
		<div inert={busy} class="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-4 py-3">
			<!-- svelte-ignore a11y_autofocus -->
			<input bind:this={title} class="bg-transparent py-1 text-[1.125rem] font-medium outline-none placeholder:text-text-faint" placeholder="Issue title" aria-label="Title" autofocus bind:value={summary} required onkeydown={(e) => !e.isComposing && e.key === 'Enter' && (e.preventDefault(), (e.metaKey || e.ctrlKey) && submit())} />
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
						<button type="button" class="flex h-control items-center gap-1.5 rounded-md border px-2 text-control hover:bg-hover" onclick={(e) => pick('assignee', e)}>
							<Avatar user={assignee} />{assignee?.name ?? 'Assignee'}
						</button>
					{/if}
					{#if fields.priority}
						<button type="button" class="flex h-control items-center gap-1.5 rounded-md border px-2 text-control hover:bg-hover" onclick={(e) => pick('priority', e)}>
							{#if priority}<JiraIcon url={priority.icon} title="" />{/if}{priority?.name ?? 'Priority'}
						</button>
					{/if}
					{#if fields.labels}
						<button type="button" class="flex h-control max-w-full items-center gap-1.5 rounded-md border px-2 text-control hover:bg-hover" onclick={(e) => pick('labels', e)}>
							<span class="truncate">{labels.length ? labels.join(', ') : 'Labels'}</span>
						</button>
					{/if}
				</div>
			{/if}
			{#if required.length}
				<!-- what the project's create screen won't go without -->
				{#key [project, type, created].join('/')}
					<FieldForm bind:this={others} fields={required} prefix="new" class="mt-2 border-t pt-3" />
				{/key}
			{/if}
		</div>
		<!-- a phone has them on top, as iOS's sheets do: at the bottom its keyboard covers them -->
		<div class="shrink-0 border-t px-4 py-2.5 max-md:order-first max-md:border-t-0 max-md:border-b max-md:py-1">
			{#if error}<p class="max-h-20 overflow-y-auto text-small break-words text-danger" role="alert">{error}</p>
			{:else if created}<p class="text-small text-text-muted" role="status">{created} created</p>{/if}
			<div class="flex items-center justify-between gap-2">
				<label class="mr-auto flex cursor-pointer items-center gap-1.5 text-small text-text-muted pointer-coarse:min-h-11 max-md:mr-0">
					<input type="checkbox" class="size-4 accent-accent" bind:checked={more} disabled={busy} />Create more
				</label>
				<button type="button" disabled={busy} class="h-control rounded-md border px-3 hover:bg-hover pointer-coarse:min-h-11 max-md:order-first max-md:-ml-3 max-md:border-0 max-md:text-text-muted" onclick={() => dialog?.close()}>Cancel</button>
				<button class="h-control shrink-0 rounded-md bg-accent px-3 text-on-accent hover:opacity-90 disabled:opacity-50 pointer-coarse:min-h-11 max-md:px-2" disabled={busy || loading || !summary.trim() || !type} title="⌘↩"
					aria-label={busy ? 'Creating…' : 'Create issue'}>{#if busy}Creating…{:else}Create<span class="max-md:hidden"> issue</span>{/if}</button>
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
	@media (max-width: 767px) {
		dialog {
			margin-top: 0;
			height: var(--visible-height, 100dvh);
			max-height: none;
			padding: var(--action-inset-top) var(--action-inset-right) var(--safe-area-bottom) var(--safe-area-left);
		}
	}
</style>
