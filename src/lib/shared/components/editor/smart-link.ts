import type { DOMOutputSpec } from '@tiptap/pm/model';
import type { Issue } from '#lib/shared/jira/api.ts';
import { getMarkRange, type Editor } from '@tiptap/core';
import { closeHistory } from '@tiptap/pm/history';
import { NodeSelection, TextSelection } from '@tiptap/pm/state';
import { occurrences, unchanged, type Occurrence } from './atoms.ts';
import { webUrl } from '#lib/shared/helpers/links.ts';
import { cardTypes, smartCard, type Display } from '#lib/shared/jira/smart-link.ts';
import { toPm, type Adf } from '#lib/shared/jira/adf.ts';

export type LinkedIssue = (url: URL) => Issue | undefined;

// Only text and a validated destination enter the DOM. Local issue fields belong to the viewer,
// never to the saved card (a customer reading the same comment may have different permissions).
export function showCard(adf: Adf, lookup?: LinkedIssue): DOMOutputSpec | undefined {
	const card = smartCard(adf);
	if (!card) return;
	const { url, kind, summary } = card;
	const inline = kind === 'Inline';
	const target = url && new URL(url);
	const issue = target ? lookup?.(target) : undefined;
	const title = issue ? issue.summary : card.title;
	const label = title || url || 'Smart link';
	const headline = issue ? issue.key + ' · ' + label : label;
	const parts: DOMOutputSpec[] = [['span', { class: 'adf-card-title' }, headline]];
	if (issue) parts.push(['span', { class: 'adf-card-status' }, issue.status.name]);
	if (!inline) {
		const detail = issue
			? [issue.type, issue.priority, issue.assignee?.name].filter(Boolean).join(' · ')
			: summary;
		if (detail) parts.push(['span', { class: 'adf-card-detail' }, detail]);
		if (target && title) parts.push(['span', { class: 'adf-card-source' }, target.host]);
	}
	const width = adf.attrs?.width;
	const embedded = kind === 'Embed';
	const attrs = {
		class: 'adf-card', contenteditable: 'false', 'data-node-type': adf.type,
		...(embedded && Number.isFinite(width) && width > 0 && width <= 100 && { style: 'width: ' + width + '%' })
	};
	if (!url) return [inline ? 'span' : 'div', attrs, ...parts];
	return ['a', { ...attrs, 'data-card-url': url, href: url, target: '_blank', rel: 'noreferrer',
		title: url, 'aria-label': title ? headline + ' · ' + url : url }, ...parts];
}

// Use the very same ADF mapping for newly created, pasted and loaded cards.
export function cardNode(adf: Adf) {
	const block = toPm({ type: 'doc', content: [adf] }).content![0];
	return adf.type === 'inlineCard' ? block.content![0] : block;
}

export function editableCard(adf?: Adf) {
	const card = smartCard(adf);
	if (!card?.url || card.list) return;
	return { ...card, url: card.url };
}

export const smartLinks = (editor: Editor) => occurrences(editor, (item) => {
	const card = editableCard(item.adf);
	if (card) return { ...item, ...card };
});
type SmartLink = Occurrence & NonNullable<ReturnType<typeof editableCard>>;

// Only a URL displayed verbatim can be replaced without losing a custom label or styled text.
export function urlAtCaret(e: Editor) {
	const { doc, selection, schema } = e.state;
	const range = getMarkRange(selection.$from, schema.marks.link);
	if (!range || selection.to > range.to) return;
	const node = doc.nodeAt(range.from);
	const mark = node?.marks[0];
	if (!node?.isText || node.marks.length !== 1 || mark?.type !== schema.marks.link || mark.attrs.adf ||
		node.text !== mark.attrs.href || node.nodeSize !== range.to - range.from || !webUrl(node.text)) return;
	return { ...range, node, url: node.text };
}

/** Keep lists, task items and headings intact. A block can split an ordinary paragraph. */
export function displays(e: Editor, item?: SmartLink): Display[] {
	if (item && !unchanged(e.state.doc, item)) return [];
	const at = item ? e.state.doc.resolve(item.pos) : e.state.selection.$from;
	const parent = at.parent.isTextblock ? at.node(-1) : at.parent;
	const block = ['doc', 'tableCell', 'tableHeader', 'expand', 'panel'].includes(parent.type.name)
		&& (!at.parent.isTextblock || at.parent.type.name === 'paragraph');
	const modes: Display[] = ['Inline'];
	if (block || item?.kind === 'Card') modes.push('Card');
	if (!item?.structured) {
		if ((block && parent.type.name !== 'panel') || item?.kind === 'Embed') modes.push('Embed');
		modes.push('URL');
	}
	return modes;
}

/** One undo step for switching between a regular URL, an inline atom and a block.
 * Never rewrite the target inside a provider's JSON-LD or a live list query. */
export function putSmartLink(e: Editor, url: string, mode: Display, item?: SmartLink, hyperlink?: ReturnType<typeof urlAtCaret>) {
	const { doc, tr, schema } = e.state;
	if (!webUrl(url) || !displays(e, item).includes(mode)) return false;
	if (item?.structured && item.url !== url) return false;
	if (hyperlink) {
		if (hyperlink.to > doc.content.size || doc.nodeAt(hyperlink.from) !== hyperlink.node) return false;
		tr.setSelection(TextSelection.create(doc, hyperlink.from, hyperlink.to));
	}
	const block = mode === 'Card' || mode === 'Embed';
	const original = item?.adf.attrs;
	const target = item?.structured ? { data: original?.data } : { url };
	const attrs = mode === item?.kind ? { ...original, ...target } : {
		...target, ...(original?.localId && { localId: original.localId }), ...(mode === 'Embed' && { layout: 'center' })
	};
	function replacement() {
		if (mode === 'URL') return schema.text(url, [schema.marks.link.create({ href: url })]);
		const card = mode === item?.kind ? { ...item.adf, attrs } : { type: cardTypes[mode], attrs };
		return schema.nodeFromJSON(cardNode(card));
	}
	const node = replacement();
	if (item && mode === item.kind) {
		tr.setNodeMarkup(item.pos, undefined, node.attrs);
	} else {
		if (item) tr.setSelection(NodeSelection.create(doc, item.pos));
		const wrap = tr.selection instanceof NodeSelection && tr.selection.node.isBlock && !block;
		tr.replaceSelectionWith(wrap ? schema.nodes.paragraph.create(null, node) : node, false);
	}
	if (!tr.docChanged) return false;
	e.view.dispatch(closeHistory(tr).scrollIntoView());
	return true;
}
