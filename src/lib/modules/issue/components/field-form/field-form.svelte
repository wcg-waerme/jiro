<script lang="ts">
	// The fields on a Jira screen (creating an issue, a transition), each with the control of its kind.
	// Inside a modal <dialog>, its pickers with it: a modal one makes the rest of the page inert.
	import type { Box } from '#lib/shared/helpers/ui.ts';
	import type { User } from '#lib/shared/jira/api.ts';
	import { Avatar } from '#lib/shared/components/avatar/index.ts';
	import { Picker } from '#lib/shared/components/picker/index.ts';
	import { change, editor } from '#lib/shared/jira/fields.ts';
	import { toAdf } from '#lib/shared/jira/adf.ts';
	import { issues, people, searchPeople, type ScreenField } from '#lib/modules/issue/model/index.ts';
	import { me } from '#lib/modules/session/model/index.ts';

	let { fields, prefix, documents = false, class: cls = '' }: { fields: Array<[string, ScreenField]>; /** Starts the controls' ids. */ prefix: string; /** Cloud creates use v3. Transitions and Server use plain strings. */ documents?: boolean; class?: string } = $props();

	const rich = $derived($me?.kind === 'cloud');
	const multiline = (id: string, f: ScreenField) => id === 'description' || id === 'environment' || f.schema.custom?.endsWith(':textarea');
	/** The values of choices, dates, numbers and text, as their controls give them. */
	let typed = $state<Record<string, string>>({});
	const child = $state<Record<string, string>>({});
	const multiple = $state<Record<string, string[]>>({});
	/** Those of people and labels, by field id: picked as the issue page picks them. */
	let picked = $state<Record<string, User | string[] | null>>({});
	let picking = $state<{ what: 'user' | 'labels'; id: string; anchor: Box; owner: Element } | null>(null);
	const pick = (what: 'user' | 'labels', e: MouseEvent, id: string) => {
		const el = e.currentTarget as Element;
		picking = picking?.owner === el ? null : { what, id, anchor: el.getBoundingClientRect(), owner: el };
	};
	const userOf = (id: string) => (picked[id] as User | null) ?? null;
	const labelsOf = (id: string) => (picked[id] as string[]) ?? [];
	const toggleLabel = (l: string, id: string) => (picked[id] = labelsOf(id).includes(l) ? labelsOf(id).filter((x) => x !== l) : [...labelsOf(id), l]);
	const knownLabels = $derived([...new Set([...Object.values(picked).flatMap((v) => (Array.isArray(v) ? v : [])), ...Object.values($issues).flatMap((i) => i.labels)])].sort());

	/** The fields' values as Jira takes them, by field id. */
	export function body(): Record<string, unknown> {
		const out: Record<string, unknown> = {};
		for (const [id, f] of fields) {
			const v = String(typed[id] ?? '');
			const kind = editor(f.schema);
			const opt = f.options?.find((o) => o.id === v) ?? null;
			// An untouched optional control must never clear a value already on the issue.
			if (kind === 'user' ? !userOf(id) : kind === 'labels' ? !labelsOf(id).length : kind === 'options' ? !multiple[id]?.length : !v.trim()) continue;
			if (f.schema.type === 'datetime') out[id] = new Date(v).toISOString().replace('Z', '+0000');
			else if (kind === 'user') out[id] = change.user(userOf(id), rich).body;
			else if (kind === 'labels') out[id] = change.labels(labelsOf(id)).body;
			else if (kind === 'option') {
				const sub = f.children?.[v]?.find((o) => o.id === child[id]);
				out[id] = sub ? { id: v, child: { id: sub.id } } : change.option(opt).body;
			}
			else if (kind === 'options') out[id] = change.options((f.options ?? []).filter((o) => multiple[id].includes(o.id))).body;
			else if (documents && kind === 'text' && multiline(id, f)) out[id] = toAdf({
				type: 'doc', content: v.split(/\r?\n/).map((text) => ({ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] }))
			});
			else if (kind === 'date' || kind === 'number' || kind === 'text') out[id] = change[kind](v).body;
		}
		return out;
	}

	export function missing() {
		const values = body();
		return fields.find(([id, f]) => f.required && !(id in values))?.[1].name;
	}

	const control = 'h-control min-w-0 w-full rounded-md border bg-card px-2 text-text pointer-coarse:min-h-11';
</script>

<div class="grid grid-cols-[minmax(0,1fr)] sm:grid-cols-[8rem_minmax(0,1fr)] items-center gap-x-3 gap-y-2 {cls}">
	{#each fields as [id, f] (id)}
		{@const kind = editor(f.schema)}
		<label class="truncate text-small text-text-muted" for="{prefix}-{id}" title={f.name}>{f.name}{#if f.required}<span aria-hidden="true"> *</span>{/if}</label>
		{#if kind === 'options'}
			<select id="{prefix}-{id}" class="min-h-20 rounded-md border bg-card px-2" multiple bind:value={multiple[id]} required={f.required}>
				{#each f.options ?? [] as o (o.id)}<option value={o.id}>{o.name}</option>{/each}
			</select>
		{:else if kind === 'option'}
			<select id="{prefix}-{id}" class={control} bind:value={typed[id]} required={f.required} onchange={() => child[id] = ''}>
				<option value=""></option>
				{#each f.options ?? [] as o (o.id)}<option value={o.id}>{o.name}</option>{/each}
			</select>
			{#if f.children?.[typed[id]]?.length}
				<label for="{prefix}-{id}-child" class="truncate text-small text-text-muted">{f.name} detail</label>
				<select id="{prefix}-{id}-child" class={control} bind:value={child[id]}>
					<option value=""></option>
					{#each f.children[typed[id]] as o (o.id)}<option value={o.id}>{o.name}</option>{/each}
				</select>
			{/if}
		{:else if f.schema.type === 'datetime'}
			<input id="{prefix}-{id}" class={control} type="datetime-local" bind:value={typed[id]} required={f.required} />
		{:else if kind === 'text' && multiline(id, f)}
			<textarea id="{prefix}-{id}" class="min-h-20 rounded-md border bg-card p-2" bind:value={typed[id]} required={f.required}></textarea>
		{:else if kind === 'date' || kind === 'number' || kind === 'text'}
			<input id="{prefix}-{id}" class={control} type={kind} step="any" bind:value={typed[id]} required={f.required} />
		{:else if kind === 'user'}
			<button id="{prefix}-{id}" type="button" class="flex h-control max-w-full items-center gap-1.5 justify-self-start rounded-md border px-2 text-control hover:bg-hover pointer-coarse:min-h-11" onclick={(e) => pick('user', e, id)}>
				<Avatar user={userOf(id)} /><span class="truncate">{userOf(id)?.name ?? 'Pick someone'}</span>
			</button>
		{:else if kind === 'labels'}
			<button id="{prefix}-{id}" type="button" class="flex h-control max-w-full items-center justify-self-start rounded-md border px-2 text-control hover:bg-hover pointer-coarse:min-h-11" onclick={(e) => pick('labels', e, id)}>
				<span class="truncate">{labelsOf(id).join(', ') || 'Pick labels'}</span>
			</button>
		{:else}
			<!-- Jira's special fields (teams, sprints) aren't set here. -->
			<span id="{prefix}-{id}" class="text-small text-text-faint">Set it in Jira</span>
		{/if}
	{/each}
</div>

{#if picking?.what === 'user'}
	{@const id = picking.id}
	<Picker
		anchor={picking.anchor}
		owner={picking.owner}
		current={userOf(id)?.id ?? '-'}
		options={[{ id: '-', label: 'Nobody', value: null as User | null }, ...$people.map((u) => ({ id: u.id, label: u.name, value: u as User | null }))]}
		placeholder="Pick someone…"
		onquery={searchPeople}
		onpick={(u: User | null) => (picked[id] = u)}
		onclose={() => (picking = null)}
	>
		{#snippet icon(u: User | null)}<Avatar user={u} />{/snippet}
	</Picker>
{:else if picking?.what === 'labels'}
	{@const id = picking.id}
	<Picker
		anchor={picking.anchor}
		owner={picking.owner}
		multi
		current={labelsOf(id)}
		options={knownLabels.map((l) => ({ id: l, label: l, value: l }))}
		placeholder="Labels…"
		create={(q) => ({ id: q, label: `Add “${q.replace(/\s+/g, '-')}”`, value: q.replace(/\s+/g, '-') })}
		onpick={(l: string) => toggleLabel(l, id)}
		onclose={() => (picking = null)}
	/>
{/if}
