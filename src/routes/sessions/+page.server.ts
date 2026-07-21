import { getSessions } from '$lib/server/sessions.js';
import { getLiveProcesses } from '$lib/server/live.js';
import { getSessionNames } from '$lib/server/session-names.js';
import type { PageServerLoad } from './$types.js';

export const load: PageServerLoad = async () => {
	const summary = await getSessions();
	const live = await getLiveProcesses();

	const allIds = summary.projectGroups.flatMap((g) => g.sessions.map((s) => s.sessionId));
	const sessionNames = await getSessionNames(allIds);

	return { summary, live, sessionNames };
};
