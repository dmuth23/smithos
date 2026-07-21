/**
 * projects.ts — reads ~/projects/CLAUDE.md to build the live project board.
 *
 * Parses the "## Active projects" section, grouped by domain (### headings),
 * stops at "### Not projects". For each project path it gathers git state,
 * last commit info, directory mtime, and STATE.md presence.
 */

import { execFileSync } from 'child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import { projectsRoot } from './paths';

export interface ProjectGitState {
	isGit: boolean;
	branch: string | null;
	dirty: boolean | null;
	aheadCount: number | null; // commits not pushed to upstream; null = no upstream/error
	lastCommitSubject: string | null;
	lastCommitDate: string | null;
}

export interface Project {
	name: string;
	path: string;
	notes: string;
	domain: string;
	exists: boolean;
	mtime: string | null;
	git: ProjectGitState;
	hasStateMd: boolean;
	stateMdPreview: string | null;
}

/** Expand ~ to the real home dir */
function expandHome(p: string): string {
	if (p.startsWith('~/')) return join(homedir(), p.slice(2));
	return p;
}

/** Run a git command safely; returns null on any error */
function gitOut(args: string[], cwd: string): string | null {
	try {
		return execFileSync('git', args, {
			cwd,
			timeout: 5000,
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'ignore']
		}).trim();
	} catch {
		return null;
	}
}

/** Gather git info for a project directory */
function getGitState(absPath: string): ProjectGitState {
	const isGitRaw = gitOut(['rev-parse', '--is-inside-work-tree'], absPath);
	if (isGitRaw !== 'true') {
		return { isGit: false, branch: null, dirty: null, aheadCount: null, lastCommitSubject: null, lastCommitDate: null };
	}

	const branch = gitOut(['rev-parse', '--abbrev-ref', 'HEAD'], absPath);

	// status --porcelain: empty string = clean, any output = dirty, null = error
	const statusOut = gitOut(['status', '--porcelain'], absPath);
	const dirty = statusOut === null ? null : statusOut.length > 0;

	// unpushed commits vs upstream; null when no upstream configured
	const aheadRaw = gitOut(['rev-list', '--count', '@{u}..HEAD'], absPath);
	const aheadCount = aheadRaw === null ? null : parseInt(aheadRaw, 10) || 0;

	const lastLog = gitOut(['log', '-1', '--format=%s%x00%ci'], absPath);
	let lastCommitSubject: string | null = null;
	let lastCommitDate: string | null = null;
	if (lastLog) {
		const parts = lastLog.split('\0');
		lastCommitSubject = parts[0]?.trim() || null;
		lastCommitDate = parts[1]?.trim() || null;
	}

	return { isGit: true, branch, dirty, aheadCount, lastCommitSubject, lastCommitDate };
}

/** Strip markdown bold/emoji and backtick wrappers from a cell value */
function cleanCell(s: string): string {
	return s
		.replace(/\*\*/g, '')
		.replace(/`([^`]+)`/g, '$1')
		.replace(/[\u{1F300}-\u{1FAFF}]/gu, '') // broad emoji range
		.replace(/[☀-➿]/gu, '') // misc symbols including ✅🔧
		.trim();
}

/** Parse the Active projects table from <projectsRoot>/CLAUDE.md */
function parseProjectsTable(): { domain: string; name: string; path: string; notes: string }[] {
	const claudeMd = join(projectsRoot(), 'CLAUDE.md');
	if (!existsSync(claudeMd)) return [];

	const text = readFileSync(claudeMd, 'utf8');
	const lines = text.split('\n');

	const results: { domain: string; name: string; path: string; notes: string }[] = [];
	let inActiveProjects = false;
	let currentDomain = '';

	for (const line of lines) {
		// Enter the Active projects section
		if (line.startsWith('## Active projects')) {
			inActiveProjects = true;
			continue;
		}

		if (!inActiveProjects) continue;

		// Stop at any subsequent ## section
		if (line.startsWith('## ') && !line.startsWith('## Active projects')) {
			break;
		}

		// Domain group heading
		if (line.startsWith('### ')) {
			const heading = line.slice(4).trim();
			// Stop at the "Not projects" section
			if (heading.toLowerCase().includes('not project')) break;
			currentDomain = heading;
			continue;
		}

		// Table data row: starts with | but not a header separator
		if (!line.startsWith('|')) continue;
		if (line.match(/^\|[-| ]+\|$/)) continue; // separator row

		const cols = line.split('|').map((c) => c.trim()).filter((_, i, arr) => i > 0 && i < arr.length - 1);
		if (cols.length < 3) continue;

		const rawName = cols[0];
		const rawPath = cols[1];
		const rawNotes = cols[2];

		// Skip header rows (Project | Path | Notes)
		if (rawName.toLowerCase() === 'project') continue;

		const name = cleanCell(rawName);
		const path = cleanCell(rawPath);
		const notes = cleanCell(rawNotes);

		if (!name || !path) continue;

		results.push({ domain: currentDomain, name, path, notes });
	}

	return results;
}

/** Load full project info for a single parsed entry */
function loadProject(entry: { domain: string; name: string; path: string; notes: string }): Project {
	const absPath = expandHome(entry.path);
	const exists = existsSync(absPath);

	let mtime: string | null = null;
	let git: ProjectGitState = { isGit: false, branch: null, dirty: null, aheadCount: null, lastCommitSubject: null, lastCommitDate: null };
	let hasStateMd = false;
	let stateMdPreview: string | null = null;

	if (exists) {
		try {
			const st = statSync(absPath);
			mtime = st.mtime.toISOString();
		} catch { /* ignore */ }

		git = getGitState(absPath);

		const stateMdPath = join(absPath, '.claude', 'STATE.md');
		hasStateMd = existsSync(stateMdPath);
		if (hasStateMd) {
			try {
				const raw = readFileSync(stateMdPath, 'utf8');
				// First 10 lines
				stateMdPreview = raw.split('\n').slice(0, 10).join('\n');
			} catch { /* ignore */ }
		}
	}

	return {
		name: entry.name,
		path: entry.path,
		notes: entry.notes,
		domain: entry.domain,
		exists,
		mtime,
		git,
		hasStateMd,
		stateMdPreview
	};
}

export interface DomainGroup {
	domain: string;
	projects: Project[];
}

/** Fallback when <projectsRoot>/CLAUDE.md has no Active-projects table:
 *  every non-hidden directory under projectsRoot is a project (Archive skipped). */
function scanProjectsDir(): { domain: string; name: string; path: string; notes: string }[] {
	const root = projectsRoot();
	let names: string[] = [];
	try {
		names = readdirSync(root);
	} catch {
		return [];
	}
	const results: { domain: string; name: string; path: string; notes: string }[] = [];
	for (const name of names.sort()) {
		if (name.startsWith('.') || name === 'Archive' || name === 'node_modules') continue;
		const abs = join(root, name);
		try {
			if (!statSync(abs).isDirectory()) continue;
		} catch {
			continue;
		}
		results.push({ domain: 'Projects', name, path: abs, notes: '' });
	}
	return results;
}

/** Public entry point: returns projects grouped by domain */
export function getProjects(): DomainGroup[] {
	let entries = parseProjectsTable();
	if (entries.length === 0) entries = scanProjectsDir();
	const byDomain = new Map<string, Project[]>();

	for (const entry of entries) {
		const project = loadProject(entry);
		if (!byDomain.has(entry.domain)) byDomain.set(entry.domain, []);
		byDomain.get(entry.domain)!.push(project);
	}

	return Array.from(byDomain.entries()).map(([domain, projects]) => ({ domain, projects }));
}
