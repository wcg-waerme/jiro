import type { Node } from '@tiptap/pm/model';
import type { Editor } from '@tiptap/core';
import type { Adf, View } from '#lib/shared/jira/adf.ts';

export type Occurrence = { node: Node; pos: number; adf: Adf; view: View };

/** A document can contain the same URL or file more than once. Address the selected occurrence only. */
export function occurrences<T>(e: Editor, read: (item: Occurrence) => T | undefined): T[] {
	const items: T[] = [];
	e.state.doc.descendants((node, pos) => {
		const { adf, view } = node.attrs;
		if (!node.isAtom || !adf || !view) return;
		const item = read({ node, pos, adf, view });
		if (item) items.push(item);
	});
	return items;
}

// An upload or another tab can move or replace a target while the user is in the picker.
export const unchanged = (doc: Node, { node, pos }: Occurrence) => pos < doc.content.size && doc.nodeAt(pos) === node;
