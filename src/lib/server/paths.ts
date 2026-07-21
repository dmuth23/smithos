/**
 * paths.ts — portable path resolution shared by the server modules.
 *
 * The app assumes project checkouts live under one root directory
 * (Claude Code's per-project transcript slugs are derived from it).
 * Default is ~/projects; override with the PROJECTS_ROOT env var
 * (absolute path or ~/-prefixed).
 */

import { homedir } from 'os';
import { join } from 'path';

/** Root directory of the user's project checkouts. */
export function projectsRoot(): string {
	const p = process.env.PROJECTS_ROOT;
	if (!p) return join(homedir(), 'projects');
	return p.startsWith('~/') ? join(homedir(), p.slice(2)) : p;
}

/** Decode a ~/.claude/projects/<slug> dir name to a display name.
 *  <projectsRoot slug>-foo  →  foo
 *  <homedir slug>-bar       →  ~bar
 *  anything else            →  unchanged
 */
export function decodeSlugDir(dir: string): string {
	const projSlug = projectsRoot().replace(/\//g, '-');
	if (dir.startsWith(projSlug + '-')) return dir.slice(projSlug.length + 1);
	const homeSlug = homedir().replace(/\//g, '-');
	if (dir.startsWith(homeSlug + '-')) return '~' + dir.slice(homeSlug.length + 1);
	return dir;
}
