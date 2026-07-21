import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getEstate } from '$lib/server/estate';

/** GET /api/estate[?visit=1] — the cockpit landing's aggregate.
 *  visit=1 marks a real landing open (updates the "since you last opened"
 *  snapshot); background polls omit it so they never eat the delta. */
export const GET: RequestHandler = async ({ url }) => {
	const markVisit = url.searchParams.get('visit') === '1';
	return json(await getEstate(markVisit));
};
