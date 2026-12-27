import { sameSession } from '#lib/modules/issue/model/service-request.ts';
import { features, me, postProduct, revalidate } from '#lib/modules/session/model/index.ts';
import { confluencePageId, type DocumentDetail, type DocumentPage } from '#lib/shared/jira/confluence.ts';

export const documentPath = (site: string, id: string) => site + '/wiki/pages/viewpage.action?pageId=' + id;

export function documentReader() {
	const owner = me.get();
	const current = () => sameSession(owner) && features.get().confluence;
	async function read<T>(input: object, signal: AbortSignal): Promise<T> {
		if (!owner?.oauth || !owner.sessionId || !current()) throw 401;
		const response = await postProduct('confluence', owner.sessionId, input, signal);
		if (signal.aborted || !current()) throw 401;
		if (response.status === 401) void revalidate(true);
		if (!response.ok) throw response.status;
		const data = await response.json();
		if (signal.aborted || !current()) throw 401;
		return data;
	}
	return {
		current,
		async detail(id: string, signal: AbortSignal) {
			const result = await read<DocumentDetail>({ id, reader: true }, signal);
			if (result.id !== id) throw 502;
			return result;
		},
		list(title: string, spaceId: string | undefined, cursor: string | undefined, signal: AbortSignal) {
			if (/^https?:\/\//i.test(title)) {
				const id = confluencePageId(URL.canParse(title) ? new URL(title) : null, owner?.site ?? '');
				if (!id) throw 400;
				return read<DocumentPage>({ list: true, ids: [id] }, signal).then(result => ({
					items: result.items.filter(item => item.id === id && (!spaceId || item.spaceId === spaceId)), next: undefined
				}));
			}
			return read<DocumentPage>({ list: true, title: title || undefined, spaceId, cursor }, signal);
		}
	};
}
