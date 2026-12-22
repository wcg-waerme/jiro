<script lang="ts">
	import { people, searchPeople } from '#lib/modules/issue/model/index.ts';
	import { Avatar } from '#lib/shared/components/avatar/index.ts';
	import { Picker } from '#lib/shared/components/picker/index.ts';
	import type { Box } from '#lib/shared/helpers/ui.ts';
	import type { User } from '#lib/shared/jira/api.ts';

	let { anchor, owner, current, clear = 'No assignee', placeholder = 'Assign to…', onpick, onclose }: {
		anchor: Box; owner?: Element;
		/** A mixed selection has no checked option. The empty value has id "-". */
		current?: string;
		clear?: string; placeholder?: string;
		onpick: (user: User | null) => void; onclose: () => void;
	} = $props();

	const options = $derived([{ id: '-', label: clear, value: null }, ...$people.map((u) => ({ id: u.id, label: u.name, value: u }))]);
</script>

<Picker {anchor} {owner} {current} {options} {placeholder} onquery={searchPeople} {onpick} {onclose}>
	{#snippet icon(user: User | null)}<Avatar {user} />{/snippet}
</Picker>
