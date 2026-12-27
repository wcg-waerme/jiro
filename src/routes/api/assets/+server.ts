import { productRequest } from '#lib/server/product-request.ts';
import { assetsPage, assetTickets, AssetsError } from '#lib/server/assets.ts';

export const POST = productRequest('assets',
	({ cloud, authorization, access }, input, active) => 'tickets' in input
		? assetTickets(cloud, authorization, input, access.site, active)
		: assetsPage(cloud, authorization, input, active),
	error => error instanceof AssetsError ? error.status : undefined);
