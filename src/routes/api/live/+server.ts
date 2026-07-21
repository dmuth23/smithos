import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types.js';
import { getLiveProcesses } from '$lib/server/live.js';

export const GET: RequestHandler = async () => {
	const summary = await getLiveProcesses();
	return json(summary);
};
