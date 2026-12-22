import { editor, type Opt } from '#lib/shared/jira/fields.ts';
import { editableOf, type Editable } from './issue.model.ts';

export type ScreenField = Editable & { children?: Record<string, Opt[]> };

/** Create and transition screens use the same controls and Jira's set operation. */
export function screenField(raw: any) {
	const field: ScreenField = editableOf(raw);
	if (field.schema.type === 'option-with-child' || field.schema.custom?.endsWith(':cascadingselect')) {
		field.schema.type = 'option';
		field.children = Object.fromEntries((raw.allowedValues ?? []).map((parent: any) => [
			String(parent.id), editableOf({ allowedValues: parent.children }).options ?? []
		]));
	}
	const kind = editor(field.schema);
	const supported = (!raw.operations || raw.operations.includes('set'))
		&& (field.schema.type === 'datetime' || (kind && kind !== 'team' && kind !== 'sprint'))
		&& ((kind !== 'option' && kind !== 'options') || !!field.options?.length);
	return { field, supported };
}
