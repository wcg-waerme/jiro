// The editor's schema: what ADF has a node or mark for (src/lib/adf.ts), plus opaque atoms for the rest, so nothing in a
// Jira document is lost by editing it here.
import { Extension, getSchema, Mark, Node } from '@tiptap/core';
import { DOMSerializer, type DOMOutputSpec, type Node as PmNode } from '@tiptap/pm/model';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import Mention from '@tiptap/extension-mention';
import { TableKit } from '@tiptap/extension-table';
import { Placeholder } from '@tiptap/extensions';
import StarterKit from '@tiptap/starter-kit';
import type { SuggestionOptions } from '@tiptap/suggestion';
import { portableCard, smartCard } from '#lib/shared/jira/smart-link.ts';
import { captionDoc, type File, type View } from '#lib/shared/jira/adf.ts';
import { cardNode, showCard, type LinkedIssue } from './smart-link.ts';
import { rest } from '#lib/shared/jira/api.ts';

/** An attachment's bytes, through the proxy (Jira serves them signed in). */
export const fileUrl = (f: File) => rest(`api/3/attachment/content/${encodeURIComponent(f.id)}`);

function file(f: File): DOMOutputSpec {
	const src = fileUrl(f);
	if (f.mime.startsWith('image/')) return ['a', { href: src, target: '_blank', rel: 'noreferrer', class: 'adf-image' }, ['img', { src, alt: f.name, loading: 'lazy' }]];
	if (f.mime.startsWith('video/')) return ['video', { src, controls: '', preload: 'metadata', class: 'adf-video', title: f.name }];
	return ['a', { href: src, target: '_blank', rel: 'noreferrer', class: 'adf-file' }, f.name];
}

/** How an opaque atom shows (`view`, made by toPm). Its `adf` is what goes back to Jira. */
function show(node: PmNode, inline: boolean, lookup?: LinkedIssue): DOMOutputSpec {
	const card = showCard(node.attrs.adf, lookup);
	if (card) return card;
	const v: View | null = node.attrs.view;
	const tag = inline ? 'span' : 'div';
	if (v?.files?.length) {
		const files = v.files.map(file);
		if (v.href) files.push(['a', { href: v.href, target: '_blank', rel: 'noreferrer', class: 'adf-file' }, v.text ?? v.href]);
		if (node.attrs.adf?.type === 'mediaSingle' && v.caption !== undefined) {
			// Use the same safe mark and atom renderers in a comment and a live description.
			const schema = node.type.schema;
			const paragraph = schema.nodeFromJSON(captionDoc(node.attrs.adf)).firstChild!;
			const caption = document.createElement('span');
			caption.className = 'adf-caption';
			caption.append(DOMSerializer.fromSchema(schema).serializeFragment(paragraph.content));
			files.push(caption);
		}
		return [tag, { class: 'adf-files', contenteditable: 'false', ...(v.width && { style: 'width: ' + v.width + '%' }) }, ...files];
	}
	if (v?.href) return ['a', { href: v.href, target: '_blank', rel: 'noreferrer' }, v.text || v.href];
	return [tag, { class: `adf-opaque adf-${v?.kind ?? 'text'}`, contenteditable: 'false', title: inline ? null : 'Edit this in Jira' }, v?.text || (v?.kind ?? '')];
}

const opaque = (name: string, inline: boolean, selectable = true, lookup?: LinkedIssue) =>
	Node.create({
		name,
		group: inline ? 'inline' : 'block',
		inline,
		atom: true,
		selectable,
		addAttributes: () => ({ adf: { default: null, rendered: false }, view: { default: null, rendered: false } }),
		parseHTML: () => [{
			tag: (inline ? 'span' : 'div') + '[data-card-url]',
			getAttrs: (el) => {
				const type = (el as HTMLElement).dataset.nodeType ?? '';
				if (inline ? type !== 'inlineCard' : type !== 'blockCard' && type !== 'embedCard') return false;
				const card = portableCard({ type, attrs: { url: (el as HTMLElement).dataset.cardUrl } });
				if (!card) return false;
				return cardNode(card).attrs ?? false;
			}
		}],
		renderText: ({ node }) => smartCard(node.attrs.adf)?.url ?? node.attrs.view?.text ?? '',
		renderHTML: ({ node }) => show(node, inline, lookup)
	});

/** Text marks Tiptap has no mark for (colour, sub/superscript…), carried as they are; a text colour shows. */
const AdfMarks = Mark.create({
	name: 'adfMarks',
	inclusive: false,
	addAttributes: () => ({ marks: { default: [], rendered: false } }),
	renderHTML: ({ mark }) => {
		const color = mark.attrs.marks.find((m: any) => m.type === 'textColor')?.attrs?.color;
		return ['span', /^#[0-9a-f]{3,8}$/i.test(color ?? '') ? { style: `color: ${color}` } : {}, 0];
	}
});

/** Keeps the ADF extras Tiptap has no use for (a table's layout, a cell's background, a paragraph's alignment). */
const AdfAttrs = Extension.create({
	name: 'adfAttrs',
	addGlobalAttributes: () => [{
		types: ['table', 'tableRow', 'tableCell', 'tableHeader', 'link', 'mention', 'paragraph', 'heading', 'blockquote', 'bulletList', 'listItem', 'orderedList', 'codeBlock', 'horizontalRule', 'taskList', 'taskItem'],
		attributes: { adf: { default: null, rendered: false, keepOnSplit: false } }
	}]
});

/** Jira's panel (info, note, warning, error, success): its blocks, edited as any; its type and colour kept. */
const Panel = Node.create({
	name: 'panel',
	group: 'block',
	// what ADF lets a panel hold: no table, no other panel
	content: '(paragraph|heading|bulletList|orderedList|codeBlock|taskList|horizontalRule|adfBlock)+',
	defining: true,
	addAttributes: () => ({ panelType: { default: 'info', rendered: false }, adf: { default: null, rendered: false } }),
	renderHTML: ({ node }) => ['div', { class: 'adf-panel', 'data-panel': node.attrs.panelType }, 0]
});

/**
 * Jira's expand: its title, then its blocks, edited as any; shut, as in Jira, till its title is clicked. A comment's
 * HTML has a <details>; the editor its own toggle, which an edit inside doesn't redraw (a <details> there would be).
 */
const Expand = Node.create({
	name: 'expand',
	group: 'block',
	content: 'block+',
	defining: true,
	addAttributes: () => ({ title: { default: '', rendered: false }, nested: { default: false, rendered: false }, adf: { default: null, rendered: false } }),
	renderHTML: ({ node }) => ['details', { class: 'adf-expand' }, ['summary', { class: 'adf-expand-title' }, node.attrs.title || 'Details'], ['div', 0]],
	addNodeView: () => ({ node }) => {
		const dom = document.createElement('div');
		dom.className = 'adf-expand';
		dom.toggleAttribute('data-shut', true);
		const title = document.createElement('button');
		title.type = 'button';
		title.className = 'adf-expand-title';
		title.contentEditable = 'false';
		title.textContent = node.attrs.title || 'Details';
		title.setAttribute('aria-expanded', 'false');
		title.onclick = () => title.setAttribute('aria-expanded', String(!dom.toggleAttribute('data-shut')));
		// the focus stays where it was: folding one while writing keeps the caret
		title.onmousedown = (e) => e.preventDefault();
		const contentDOM = document.createElement('div');
		dom.append(title, contentDOM);
		return {
			dom,
			contentDOM,
			update: (n) => n.type === node.type && ((title.textContent = n.attrs.title || 'Details'), true),
			stopEvent: (e) => title.contains(e.target as globalThis.Node),
			ignoreMutation: (m) => title.contains(m.target) || (m.target === dom && m.type === 'attributes')
		};
	}
});

export type Person = { id: string; label: string };

const link = { autolink: true, openOnClick: false, defaultProtocol: 'https' };
const inline = (people?: Partial<SuggestionOptions<Person>>, selectable = true, lookup?: LinkedIssue) => [
	Mention.configure({ HTMLAttributes: { class: 'mention' }, ...(people && { suggestion: people }) }),
	opaque('adfInline', true, selectable, lookup),
	AdfMarks,
	AdfAttrs
];

export const captionExtensions = () => [
	StarterKit.configure({ link, trailingNode: false, document: false }),
	Node.create({ name: 'doc', topNode: true, content: 'paragraph' }),
	// Clicking into a short caption should place a caret rather than select and replace an opaque atom.
	...inline(undefined, false),
	Placeholder.configure({ placeholder: 'Caption' })
];

/** `people`: the `@` suggestion's search and menu; without it mentions show but can't be typed. */
export const extensions = (placeholder = '', people?: Partial<SuggestionOptions<Person>>, lookup?: LinkedIssue) => [
	StarterKit.configure({ link, trailingNode: false }),
	TableKit.configure({ table: { renderWrapper: true } }),
	TaskList,
	// the editor's own view of an item names its type too, as the static HTML of a comment does: the CSS finds both
	// Jira's task items hold inline text and subtasks. Don't offer block transforms we cannot serialize.
	TaskItem.extend({ content: () => 'paragraph+ taskList*' }).configure({ nested: true, HTMLAttributes: { 'data-type': 'taskItem' } }),
	Panel,
	Expand,
	opaque('adfBlock', false, true, lookup),
	...inline(people, true, lookup),
	Placeholder.configure({ placeholder })
];

// Never export another issue's locally resolved title, status or assignee to the clipboard.
let clipboard: DOMSerializer;
export const clipboardSerializer = () => clipboard ??= DOMSerializer.fromSchema(getSchema(extensions()));
