import { openDirectory } from './library-navigation.ts';
import { sameSession } from '#lib/modules/issue/model/service-request.ts';
import { features, me, postProduct, revalidate } from '#lib/modules/session/model/index.ts';
import type { AssetRef, AssetRequest, AssetsPage } from '#lib/shared/jira/assets.ts';

export function openAssets(link?: AssetRef) {
	if (features.get().assets) return openDirectory('objects', link && link.workspaceId + ':' + link.id);
}

export function assetReader() {
	const owner = me.get();
	const current = () => sameSession(owner) && features.get().assets;
	async function read(input: AssetRequest, signal: AbortSignal) {
		if (!owner?.oauth || !owner.sessionId || !current()) throw 401;
		const response = await postProduct('assets', owner.sessionId, input, signal);
		if (signal.aborted || !current()) throw 401;
		if (response.status === 401) void revalidate(true);
		if (!response.ok) throw response.status;
		const page: AssetsPage = await response.json();
		if (!current()) throw 401;
		if ('id' in input && (page.items.length !== 1 || page.items[0].id !== input.id || (input.workspaceId && page.items[0].workspaceId !== input.workspaceId))) throw 502;
		return page;
	}
	return { current, read };
}
