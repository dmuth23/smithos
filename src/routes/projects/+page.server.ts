import { getProjects } from '$lib/server/projects.js';
import { getEfforts } from '$lib/server/efforts.js';
import type { PageServerLoad } from './$types.js';

export const load: PageServerLoad = async () => {
	const groups = getProjects();
	const efforts = getEfforts(groups);
	return { groups, efforts };
};
