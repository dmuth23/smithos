import { getProjects } from '$lib/server/projects.js';
import { dispatchEnabled, listRuns } from '$lib/server/dispatch.js';
import type { PageServerLoad } from './$types.js';

export const load: PageServerLoad = async () => {
	const enabled = dispatchEnabled();

	// Flat list of existing projects for the selector
	const groups = getProjects();
	const projects = groups
		.flatMap((g) => g.projects)
		.filter((p) => p.exists)
		.map((p) => ({ name: p.name, path: p.path }));

	// Initial runs list (client will poll for updates)
	const runs = enabled ? listRuns() : [];

	return { enabled, projects, runs };
};
