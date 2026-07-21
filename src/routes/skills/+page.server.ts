import { getSkills } from '$lib/server/skills.js';
import type { PageServerLoad } from './$types.js';

export const load: PageServerLoad = async () => {
	const summary = await getSkills();
	return { summary };
};
