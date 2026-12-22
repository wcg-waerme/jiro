<script lang="ts">
	import { issues } from '#lib/modules/issue/model/index.ts';
	import { Picker } from '#lib/shared/components/picker/index.ts';
	import type { Box } from '#lib/shared/helpers/ui.ts';

	let { anchor, owner, current, extra = [], suggest = true, placeholder = 'Labels…', onpick, onclose }: {
		anchor: Box; owner?: Element;
		current: string[]; extra?: string[];
		/** Custom label fields can have their own vocabulary. */
		suggest?: boolean; placeholder?: string;
		onpick: (label: string) => void; onclose: () => void;
	} = $props();

	const known = $derived(suggest ? Object.values($issues).flatMap((i) => i.labels) : []);
	const labels = $derived([...new Set([...current, ...extra, ...known])].sort());
	const options = $derived(labels.map((label) => ({ id: label, label, value: label })));
	function create(query: string) {
		const value = query.replace(/\s+/g, '-');
		return { id: value, label: 'Add “' + value + '”', value };
	}
</script>

<Picker {anchor} {owner} multi {current} {options} {placeholder} {create} {onpick} {onclose} />
