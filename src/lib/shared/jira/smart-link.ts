import { destination } from '#lib/shared/helpers/links.ts';
import type { Adf } from './adf.ts';

export const cardTypes = { Inline: 'inlineCard', Card: 'blockCard', Embed: 'embedCard' } as const;
export type CardKind = keyof typeof cardTypes;
export type Display = CardKind | 'URL';

const label = (s: unknown) => typeof s === 'string' ? s.trim() : '';

/** JSON-LD URLs may be a string or a Link object. Use only a single unambiguous target. */
function target(value: unknown) {
	if (Array.isArray(value)) value = value.length === 1 ? value[0] : null;
	if (value && typeof value === 'object') {
		const link = value as { href?: unknown; '@id'?: unknown };
		value = link.href ?? link['@id'];
	}
	return destination(value) ? value as string : undefined;
}

/** Never execute, inject or resolve a provider's preview. The source ADF stays intact. */
export function smartCard(n?: Adf) {
	const kind = n?.type === 'inlineCard' ? 'Inline' : n?.type === 'blockCard' ? 'Card' : n?.type === 'embedCard' ? 'Embed' : null;
	if (!kind) return;
	const attrs = n?.attrs ?? {};
	const structured = Object.hasOwn(attrs, 'data');
	const list = Object.hasOwn(attrs, 'datasource');
	const data = attrs.data?.data ?? attrs.data;
	const url = structured ? target(data?.url ?? data?.['@id']) : target(attrs.url);
	const title = label(data?.name) || label(data?.title) || (list ? 'Linked list' : '');
	const summary = label(data?.summary) || label(data?.description);
	return { kind: kind as CardKind, url, title, summary, structured, list };
}

/** Clipboard data belongs to a different document. Keep the target and layout, never IDs or hidden provider state. */
export function portableCard(node: Adf): Adf | undefined {
	const card = smartCard(node);
	if (!card?.url) return;
	const attrs: Record<string, unknown> = { url: card.url };
	if (card.kind === 'Embed') {
		const { layout, width } = node.attrs ?? {};
		attrs.layout = ['center', 'wide', 'full-width', 'wrap-right', 'wrap-left', 'align-start', 'align-end'].includes(layout) ? layout : 'center';
		if (Number.isFinite(width) && width > 0 && width <= 100) attrs.width = width;
	}
	return { type: node.type, attrs };
}
