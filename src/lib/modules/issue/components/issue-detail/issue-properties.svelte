<script lang="ts" module>
	import { localChoice } from '#lib/modules/session/model/local-choice.ts';
	import { kept } from '#lib/shared/helpers/ui.ts';

	const PROPS = 18;
	/** A property's name: beside its value, above it on a phone, as a field's label. */
	const LABEL = 'max-md:min-h-0 max-md:pt-3';
	/** The properties column's width in rem, dragged by its edge. */
	export const propsWidth = kept('rem.props', PROPS);
	/** Fields kept among the shown ones whatever the project's stats say, by field id (Jira's are the same in every project). */
	const pinned = localChoice<string[]>('fields.pinned', []);
</script>

<script lang="ts">
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import Pin from '@lucide/svelte/icons/pin';
	import { arrange, change, editor, sig, type Editor as Kind, type Opt, type Row } from '#lib/shared/jira/fields.ts';
	import { dur, rest, secs, type Issue, type Item, type User } from '#lib/shared/jira/api.ts';
	import { planningOf } from '#lib/shared/jira/planning.ts';
	import { assign, editable, estimate, fieldMeta, findSprints, findTeams, logWork, metaKey, mrs, mrUrl, prioritize, retype, setField, setLabels, type Editable } from '#lib/modules/issue/model/index.ts';
	import { me } from '#lib/modules/session/model/index.ts';
	import { ago, color, type Box } from '#lib/shared/helpers/ui.ts';
	import { UserPicker, LabelPicker } from '#lib/modules/issue/components/field-pickers/index.ts';
	import { Picker } from '#lib/shared/components/picker/index.ts';
	import { Avatar } from '#lib/shared/components/avatar/index.ts';
	import { Resizer } from '#lib/shared/components/resizer/index.ts';
	import { JiraIcon } from '#lib/shared/components/jira-icon/index.ts';
	import { StatusIcon } from '#lib/modules/issue/components/status-icon/index.ts';
	import { MrStatus } from '#lib/modules/issue/components/mr-status/index.ts';
	import { when } from '#lib/shared/helpers/ui.ts';
	import UsersRound from '@lucide/svelte/icons/users-round';
	import { IssueSecurity } from '#lib/modules/issue/components/issue-security/index.ts';

	let { issue, compact, onclose, onerror, onstatus, onopen, children }: {
		issue: Issue;
		onerror: (e: unknown) => void;
		compact: boolean;
		onopen: (key: string) => void;
		onclose: () => void;
		onstatus: (el: Element, issue: Issue) => void;
		children: import('svelte').Snippet<[import('svelte').Snippet]>;
	} = $props();
	const rich = $derived($me?.kind === 'cloud');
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
	const fields = $derived.by(() => {
		const { shown, more } = arrange(issue.props, meta, own, issue.status.cat, $pinned);
		if (!rich) return { shown, more };
		const planning = planningOf(issue);
		const generic = (row: Row) => row.id !== 'security' && row.id !== 'issuerestriction' && !planning.some(link => link.field === row.id);
		return { shown: shown.filter(generic), more: more.filter(generic) };
	});
	const pin = (id: string) => pinned.set($pinned.includes(id) ? $pinned.filter((x) => x !== id) : [...$pinned, id]);
	let showMore = $state(false);
	const loaded = $derived(issue.description !== undefined);

	// what Jira's edit screen lets change on this issue: nothing until it answers (offline: the issue is read-only)
	let can = $state<Record<string, Editable>>({});
	$effect(() => {
		editable(issue).then(
			(e) => (can = e),
			() => {}
		);
	});

	// editing a property: a picker under its value (choices, labels), or typed in its place (a date, a number, text)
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

	// a property's value keeps to one line, scrolling sideways, as Linear's; all of it, wrapped, while it is edited or
	// has the keyboard's focus (`unfold` in app.css)
	const line = 'shrink-0 whitespace-nowrap unfolded:shrink unfolded:whitespace-normal';
	const ONE = 'flex-nowrap overflow-x-auto [scrollbar-width:none] unfold:flex-wrap';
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

{@render children(basics)}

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
		{#if rich && loaded}
			{#key issue.key}<IssueSecurity {issue} {onclose} {onerror} />{/key}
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

{#if picking && picker}
	{@const { id, kind } = picking.what}
	{@const { anchor, owner } = picking}
	{@const onclose = () => (picking = null)}
	{#if kind === 'user'}
		{@const who = id === 'assignee' ? issue.assignee : rowOf(id)?.items[0]?.user}
		<UserPicker {anchor} {owner} current={who?.id ?? '-'} clear={id === 'assignee' ? 'No assignee' : 'Empty'}
			placeholder="{picker.name}…" onpick={(user) => pick({ user })} {onclose} />
	{:else if kind === 'labels'}
		<LabelPicker {anchor} {owner} current={texts(id)} suggest={id === 'labels'}
			placeholder="{picker.name}…" onpick={(label) => pick({ label })} {onclose} />
	{:else}
		<Picker
			{anchor} {owner}
			multi={picker.multi}
			options={picker.options}
			current={picker.current}
			placeholder="{picker.name}…"
			onquery={kind === 'team'
				? (q) => findTeams(picking!.what.id, q, (r) => (teams = r)).then((r) => (teams = r), onerror)
				: kind === 'sprint'
					? (q) => findSprints(picking!.what.id, q).then((r) => (teams = r), onerror)
					: undefined}
			onpick={pick}
			{onclose}
		>
			{#snippet icon(v: Picked)}
				{#if v.opt?.icon}<JiraIcon url={v.opt.icon} title="" />{:else if kind === 'team' && v.opt}<UsersRound class="size-icon shrink-0 text-text-faint" />{/if}
			{/snippet}
		</Picker>
	{/if}
{/if}
