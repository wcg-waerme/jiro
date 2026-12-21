// Shared by the slash menu and the touch-friendly formatting picker.
import type { Editor } from '@tiptap/core';
import type { Node } from '@tiptap/pm/model';
import { toPm, type Adf } from '#lib/shared/jira/adf.ts';

export type Field = 'Link URL' | 'Smart link URL' | 'Edit smart link' | 'Section title' | 'Code language' | 'Status text' | 'Date' | 'Image options';
export type Action = { label: string; keywords?: string; field?: Field; run?: (e: Editor) => void };

export const listItem = (e: Editor) => e.isActive('taskItem') ? 'taskItem' : e.isActive('listItem') ? 'listItem' : null;

export function smartUrl(value: unknown): value is string {
	if (typeof value !== 'string' || !/^https?:\/\/[^\s\\]+$/i.test(value) || !URL.canParse(value)) return false;
	const url = new URL(value);
	return !url.username && !url.password;
}

// Cards carrying structured data are opaque. Changing just their URL could leave two different targets.
function cardKind(adf?: Adf) {
	if (!adf?.attrs || typeof adf.attrs !== 'object' || 'data' in adf.attrs || !smartUrl(adf.attrs.url)) return;
	if (adf.type === 'inlineCard') return 'Inline';
	if (adf.type === 'blockCard') return 'Card';
	if (adf.type === 'embedCard') return 'Embed';
}

type SmartLink = { node: Node; pos: number; kind: string; url: string };

export function smartLinks(e: Editor) {
	const links: SmartLink[] = [];
	e.state.doc.descendants((node, pos) => {
		const kind = cardKind(node.attrs.adf);
		if (kind) links.push({ node, pos, kind, url: node.attrs.adf.attrs.url });
	});
	return links;
}

export function editSmartLink(e: Editor, { node, pos }: SmartLink, url: string) {
	const { doc, tr } = e.state;
	// A pending upload can move a card while the picker is open, even onto an identical link.
	if (pos >= doc.content.size || doc.nodeAt(pos) !== node || !smartUrl(url)) return false;
	const { adf, view } = node.attrs;
	e.view.dispatch(tr.setNodeMarkup(pos, undefined, {
		...node.attrs, adf: { ...adf, attrs: { ...adf.attrs, url } }, view: { ...view, href: url, text: url }
	}));
	return true;
}

const table: Action[] = [
	{ label: 'Add row below', run: (e) => e.commands.addRowAfter() },
	{ label: 'Add column right', run: (e) => e.commands.addColumnAfter() },
	{ label: 'Add row above', run: (e) => e.commands.addRowBefore() },
	{ label: 'Add column left', run: (e) => e.commands.addColumnBefore() },
	{ label: 'Toggle header row', run: (e) => e.commands.toggleHeaderRow() },
	{ label: 'Merge or split cells', run: (e) => e.commands.mergeOrSplit() },
	{ label: 'Delete row', run: (e) => e.commands.deleteRow() },
	{ label: 'Delete column', run: (e) => e.commands.deleteColumn() },
	{ label: 'Delete table', run: (e) => e.commands.deleteTable() }
];

export function actions(e: Editor): Action[] {
	const items: Action[] = [];
	const inside = (type: string) => e.isActive(type);
	let hasImage = false;
	let hasCard = false;
	e.state.doc.descendants(({ attrs }) => {
		if (attrs.adf?.type === 'mediaSingle' && attrs.view?.files?.[0]?.mime.startsWith('image/')) hasImage = true;
		if (!hasCard && cardKind(attrs.adf)) hasCard = true;
		return !hasImage || !hasCard;
	});
	if (hasImage) items.push({ label: 'Image options', keywords: 'size width caption', field: 'Image options' });
	if (inside('table')) items.push(...table);
	if (inside('codeBlock')) return [...items,
		{ label: 'Code language', field: 'Code language' },
		{ label: 'Paragraph', run: (e) => e.commands.setParagraph() }
	];
	const li = listItem(e);
	if (li) items.push(
		{ label: 'Indent', run: (e) => e.commands.sinkListItem(li) },
		{ label: 'Outdent', run: (e) => e.commands.liftListItem(li) }
	);
	items.push(
		{ label: 'Checklist', keywords: 'task todo', run: (e) => e.commands.toggleTaskList() },
		{ label: 'Bullet list', run: (e) => e.commands.toggleBulletList() },
		{ label: 'Numbered list', run: (e) => e.commands.toggleOrderedList() },
		{ label: 'Link', field: 'Link URL' },
		{ label: 'Smart link', field: 'Smart link URL' }
	);
	if (hasCard) items.push({ label: 'Edit smart link', keywords: 'card embed URL', field: 'Edit smart link' });
	items.push(
		{ label: 'Date', field: 'Date' },
		{ label: 'Status', field: 'Status text' },
		{ label: 'Paragraph', run: (e) => e.commands.setParagraph() },
		{ label: 'Clear formatting', run: (e) => e.commands.unsetAllMarks() }
	);
	if (li === 'taskItem') return items;
	for (const level of [1, 2, 3, 4, 5, 6] as const) items.push({
		label: 'Heading ' + level, keywords: 'h' + level, run: (e) => e.commands.setHeading({ level })
	});
	items.push(
		{ label: 'Quote', run: (e) => e.commands.toggleBlockquote() },
		{ label: 'Code block', run: (e) => e.commands.toggleCodeBlock() },
		{ label: 'Divider', keywords: 'rule', run: (e) => e.commands.setHorizontalRule() }
	);
	if (inside('expand')) items.push(
		{ label: 'Rename section', field: 'Section title' },
		{ label: 'Unwrap section', run: (e) => e.commands.lift('expand') }
	);
	if (inside('panel')) items.push({ label: 'Unwrap panel', run: (e) => e.commands.lift('panel') });
	if (!li && !inside('blockquote')) {
		if (!inside('panel') && !inside('expand')) items.push({ label: 'Expandable section', keywords: 'details', field: 'Section title' });
		if (!inside('panel') && !inside('table')) items.push({ label: 'Table', run: (e) => e.commands.insertTable({ rows: 3, cols: 2, withHeaderRow: true }) });
		for (const panelType of ['info', 'note', 'warning', 'success', 'error']) items.push({
			label: 'Panel · ' + panelType,
			run: (e) => e.isActive('panel') ? e.commands.updateAttributes('panel', { panelType }) : e.commands.wrapIn('panel', { panelType })
		});
	}
	return items;
}

export function initial(e: Editor, field: Field): string {
	if (field === 'Link URL') return e.getAttributes('link').href ?? '';
	if (field === 'Code language') return e.getAttributes('codeBlock').language ?? '';
	if (field === 'Section title') return e.getAttributes('expand').title ?? '';
	return '';
}

/** An inline Jira atom, rendered by exactly the same path as an existing one. */
function insert(e: Editor, node: Adf) {
	const pm = toPm({ type: 'doc', content: [{ type: 'paragraph', content: [node] }] });
	e.commands.insertContent(pm.content![0].content!);
}

export function apply(e: Editor, field: Field, value: string) {
	switch (field) {
		case 'Link URL': {
			const link = e.getAttributes('link');
			if (e.state.selection.empty && !link.href) {
				e.commands.insertContent({ type: 'text', text: value, marks: [{ type: 'link', attrs: { href: value } }] });
			} else {
				e.chain().extendMarkRange('link').setLink({ href: value }).run();
			}
			break;
		}
		case 'Smart link URL':
			insert(e, { type: 'inlineCard', attrs: { url: value } });
			break;
		case 'Status text':
			insert(e, { type: 'status', attrs: { text: value, color: 'neutral', localId: crypto.randomUUID() } });
			break;
		case 'Date':
			insert(e, { type: 'date', attrs: { timestamp: String(Date.parse(value)) } });
			break;
		case 'Code language':
			e.commands.updateAttributes('codeBlock', { language: value || null });
			break;
		case 'Section title':
			if (e.isActive('expand')) e.commands.updateAttributes('expand', { title: value });
			else {
				const nested = e.isActive('table');
				if (!e.commands.wrapIn('expand', { title: value, nested })) return;
				// Only newly inserted sections open for editing. Existing ones start folded.
				const { $from } = e.state.selection;
				for (let depth = $from.depth; depth > 0; depth--) {
					if ($from.node(depth).type.name !== 'expand') continue;
					const el = e.view.nodeDOM($from.before(depth)) as HTMLElement | null;
					el?.removeAttribute('data-shut');
					el?.querySelector('button')?.setAttribute('aria-expanded', 'true');
					break;
				}
			}
	}
}
