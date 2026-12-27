import { productRequest } from '#lib/server/product-request.ts';
import { graphActivity, graphPage } from '#lib/server/planning-graph.ts';
import { goalTypes, PlanningError } from '#lib/server/planning-write.ts';

export const POST = productRequest('planning', ({ cloud, authorization, account, features }, input) => {
	if (input.section === 'goalTypes') {
		if (!features.write || Object.keys(input).length !== 1) throw new TypeError();
		return goalTypes(cloud, authorization);
	}
	return input.section == null
		? graphPage(cloud, authorization, input, account)
		: graphActivity(cloud, authorization, input);
}, error => error instanceof PlanningError ? error.status : undefined);
