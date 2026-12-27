import { productRequest } from '#lib/server/product-request.ts';
import { confluenceRequest, ConfluenceError } from '#lib/server/confluence.ts';

export const POST = productRequest('confluence',
	({ cloud, authorization, access }, input) => confluenceRequest(cloud, authorization, input, access.site),
	error => error instanceof ConfluenceError ? error.status : undefined);
