<script lang="ts">
	import CircleCheck from '@lucide/svelte/icons/circle-check';
	import CircleDashed from '@lucide/svelte/icons/circle-dashed';
	import Copy from '@lucide/svelte/icons/copy';
	import ExternalLink from '@lucide/svelte/icons/external-link';
	import Eye from '@lucide/svelte/icons/eye';
	import Link from '@lucide/svelte/icons/link';
	import SquareArrowOutUpRight from '@lucide/svelte/icons/square-arrow-out-up-right';
	import UserMinus from '@lucide/svelte/icons/user-minus';
	import UserPlus from '@lucide/svelte/icons/user-plus';
	import ListTodo from '@lucide/svelte/icons/list-todo';
	import { assign, each } from '#lib/modules/issue/model/edit.model.ts';
	import { me } from '#lib/modules/session/model/session.model.ts';
	import { Picker } from '#lib/shared/components/picker/index.ts';
	import type { Box } from '#lib/shared/helpers/ui.ts';
	import type { Issue } from '#lib/shared/jira/api.ts';

	// a row's or card's right-click menu: its actions at the pointer
	let {
		anchor,
		owner,
		issue,
		onopen,
		onlook,
		onmark,
		marked = false,
		onstatus,
		keys,
		onsprint,
		oncopy,
		onerror,
		onclose
	}: {
		anchor: Box;
		owner: Element;
		issue: Issue;
		onopen: (key: string) => void;
		/** None on a phone, where a look is the issue opened. */
		onlook?: (key: string) => void;
		/** Marks the row for a change to several, or unmarks it: a touch screen's ⌘-click. */
		onmark?: (key: string) => void;
		marked?: boolean;
		/** The status picker, where this menu was. */
		onstatus: () => void;
		keys: string[];
		onsprint?: () => void;
		/** Copies the text and says so. */
		oncopy: (text: string) => void;
		onerror: (e: unknown) => void;
		onclose: () => void;
	} = $props();

	type Item = { label: string; Icon: typeof Copy; run: () => void };
	const link = $derived(`${$me?.site}/browse/${issue.key}`);
	const mine = $derived(!!$me && issue.assignee?.id === $me.user.id);
	const many = $derived(keys.length > 1);
	function assignMarked() {
		each(keys, (k) => assign(k, $me!.user)).then((failed) => failed && onerror(new Error(failed)), onerror);
	}
	const items = $derived<Item[]>([
		{ label: 'Open', Icon: SquareArrowOutUpRight, run: () => onopen(issue.key) },
		...(onlook ? [{ label: 'Quick look', Icon: Eye, run: () => onlook(issue.key) }] : []),
		...(onmark ? [{ label: marked ? 'Unmark' : 'Mark for a bulk change', Icon: CircleCheck, run: () => onmark(issue.key) }] : []),
		{ label: many ? `Change status of ${keys.length} issues…` : 'Change status…', Icon: CircleDashed, run: onstatus },
		...(onsprint ? [{ label: many ? `Move ${keys.length} issues to sprint…` : 'Move to sprint…', Icon: ListTodo, run: onsprint }] : []),
		many ? { label: `Assign ${keys.length} issues to me`, Icon: UserPlus, run: assignMarked } :
			{ label: mine ? 'Unassign' : 'Assign to me', Icon: mine ? UserMinus : UserPlus, run: () => assign(issue.key, mine ? null : $me!.user).catch(onerror) },
		{ label: 'Copy link', Icon: Link, run: () => oncopy(link) },
		{ label: `Copy ${issue.key}`, Icon: Copy, run: () => oncopy(issue.key) },
		{ label: 'Open in Jira', Icon: ExternalLink, run: () => window.open(link, '_blank') }
	]);
</script>

<Picker {anchor} {owner} options={items.map((a) => ({ id: a.label, label: a.label, value: a }))} placeholder="{issue.key}…" onpick={(a: Item) => a.run()} {onclose}>
	{#snippet icon(a: Item)}<a.Icon class="size-icon-sm text-text-muted" />{/snippet}
</Picker>
