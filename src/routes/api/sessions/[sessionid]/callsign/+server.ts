import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types.js';
import { isValidSessionId } from '$lib/server/session-names.js';
import { launchCallsign } from '$lib/server/callsign.js';
import { getLiveProcesses } from '$lib/server/live.js';

/** POST — callsign a live session: dispatch a headless run that reads the
 *  session's transcript and coins its display name. Single click, no body. */
export const POST: RequestHandler = async ({ params }) => {
	const sessionId = params.sessionid;
	if (!isValidSessionId(sessionId)) {
		throw error(400, 'invalid session id');
	}

	// cwd comes from the live process — callsignPending is for live cards only
	const live = await getLiveProcesses();
	const proc = live.processes.find((p) => p.sessionId === sessionId);
	if (!proc) {
		throw error(404, 'no live session with that id');
	}

	try {
		const runid = await launchCallsign(sessionId, proc.cwd);
		return json({ ok: true, runid });
	} catch (e) {
		throw error(409, e instanceof Error ? e.message : 'callsignPending failed');
	}
};
