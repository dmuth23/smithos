/**
 * efforts.ts — scans <project>/efforts/ across all active projects,
 * returning a flat list of effort summaries.
 *
 * Data shape learned from real dirs:
 *   STATE.md is the canonical state file (GOAL, TIER/PHASE at top).
 *   BRIEF.md sometimes exists instead or alongside STATE.md.
 *   INDEX.md at the root of efforts/ is a registry — not an effort dir itself.
 *   Central-mirror slugs use "project--slug" naming; in-project slugs are plain.
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';
import { homedir } from 'os';
import type { DomainGroup } from './projects.js';

export interface Effort {
	slug: string;
	project: string;
	path: string;
	goal: string | null;
	phase: string | null;
	stateFileFound: string | null;
}

/** Attempt to extract GOAL and phase/tier line from a state file */
function parseStateFile(content: string): { goal: string | null; phase: string | null } {
	const lines = content.split('\n');
	let goal: string | null = null;
	let phase: string | null = null;

	for (const line of lines) {
		// Match **GOAL:** or GOAL:
		const goalMatch = line.match(/\*?\*?GOAL:?\*?\*?\s*(.+)/i);
		if (goalMatch && !goal) {
			goal = goalMatch[1].trim().slice(0, 120);
		}
		// Match **PHASE:** or **Status:** or **Tier:... Phase:**
		const phaseMatch = line.match(/\*?\*?(?:PHASE|Status):?\*?\*?\s*([^\s*][^*\n]+)/i);
		if (phaseMatch && !phase) {
			phase = phaseMatch[1].trim().slice(0, 60);
		}
		// Tier line often has phase embedded: **TIER:** standard **PHASE:** spec/build
		const tierPhaseMatch = line.match(/PHASE:?\*?\*?\s*([^*\n]+)/i);
		if (tierPhaseMatch && !phase) {
			phase = tierPhaseMatch[1].trim().slice(0, 60);
		}
		if (goal && phase) break;
	}

	return { goal, phase };
}

/** Find and parse the best state file in an effort directory */
function readEffortState(effortPath: string): { goal: string | null; phase: string | null; stateFileFound: string | null } {
	for (const candidate of ['STATE.md', 'BRIEF.md', 'README.md']) {
		const fp = join(effortPath, candidate);
		if (existsSync(fp)) {
			try {
				const content = readFileSync(fp, 'utf8');
				const parsed = parseStateFile(content);
				return { ...parsed, stateFileFound: candidate };
			} catch { /* ignore */ }
		}
	}
	return { goal: null, phase: null, stateFileFound: null };
}

/** Scan a project's efforts/ dir and return effort summaries */
function scanProjectEfforts(projectName: string, projectAbsPath: string): Effort[] {
	const effortsDir = join(projectAbsPath, 'efforts');
	if (!existsSync(effortsDir)) return [];

	let entries: string[];
	try {
		entries = readdirSync(effortsDir);
	} catch {
		return [];
	}

	const efforts: Effort[] = [];

	for (const entry of entries) {
		const effortPath = join(effortsDir, entry);
		// Only process directories; skip INDEX.md, README.md, etc. at root level
		try {
			if (!statSync(effortPath).isDirectory()) continue;
		} catch {
			continue;
		}

		const { goal, phase, stateFileFound } = readEffortState(effortPath);
		efforts.push({
			slug: entry,
			project: projectName,
			path: effortPath,
			goal,
			phase,
			stateFileFound
		});
	}

	return efforts;
}

/** Expand ~ to the real home dir */
function expandHome(p: string): string {
	if (p.startsWith('~/')) return join(homedir(), p.slice(2));
	return p;
}

/** Public entry point: returns all efforts across all projects in the domain groups */
export function getEfforts(groups: DomainGroup[]): Effort[] {
	const all: Effort[] = [];
	for (const group of groups) {
		for (const project of group.projects) {
			if (!project.exists) continue;
			const absPath = expandHome(project.path);
			const efforts = scanProjectEfforts(project.name, absPath);
			all.push(...efforts);
		}
	}
	return all;
}
