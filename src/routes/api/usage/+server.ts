import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getUsageReport } from '$lib/server/usage';
import { getLimits } from '$lib/server/limits';

/** GET /api/usage — per-project cap-share + burn-shape for the drill-down.
 *  Window starts derive from the limits feed's reset instants when it's up
 *  (resetsAt − window length); rolling windows otherwise. */
export const GET: RequestHandler = async () => {
	let fiveH: number | undefined;
	let week: number | undefined;
	try {
		const limits: any = await getLimits();
		if (limits?.available) {
			for (const w of limits.windows ?? []) {
				const resets = Date.parse(w.resetsAt ?? '');
				if (!Number.isFinite(resets)) continue;
				if (w.kind === 'session') fiveH = resets - 5 * 3600 * 1000;
				if (w.kind === 'weekly_all') week = resets - 7 * 24 * 3600 * 1000;
			}
		}
	} catch {
		// limits feed down — rolling windows
	}
	return json(await getUsageReport({ fiveH, week }));
};
