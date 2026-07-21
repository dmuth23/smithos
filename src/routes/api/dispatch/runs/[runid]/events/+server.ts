import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types.js';
import { dispatchEnabled, readEvents, getMeta } from '$lib/server/dispatch.js';

/** Polling endpoint: returns raw JSONL events from byte offset + run status. */
export const GET: RequestHandler = async ({ params, url }) => {
	if (!dispatchEnabled()) {
		throw error(403, 'DISPATCH_ENABLED is not set to "1"');
	}

	const fromByte = parseInt(url.searchParams.get('from') ?? '0', 10);
	const meta = getMeta(params.runid);
	if (!meta) throw error(404, 'run not found');

	const { events, nextByte } = readEvents(params.runid, isNaN(fromByte) ? 0 : fromByte);

	return json({ events, nextByte, status: meta.status });
};
