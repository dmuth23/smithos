/**
 * skills.ts — Skill & memory browser data reader.
 *
 * Skills: reads ~/.claude/skills/ — each entry is a symlink into the canonical
 *   skill repo. Parses SKILL.md frontmatter (name, description) for each skill.
 *
 * Usage counts: mirrors skill_usage.py
 *   (~/.claude/skills/skill-library-audit/scripts/skill_usage.py):
 *   scans ~/.claude/projects/**\/*.jsonl for compact-JSON "name":"Skill" tool_use
 *   records, deduped on the unique tool-use id (toolu_…).
 *   [cite: skill_usage.py lines 56–103 (scan loop), 87–95 (Skill dedup)]
 *   Capped at MAX_FILES_PER_PROJECT newest files per project slug dir (recursive),
 *   so scan cost is bounded; usageCapped is set in the return value when any
 *   project dir exceeded the cap.
 *
 * Memory: reads ~/.claude/projects/<slug>/memory/ *.md (excluding MEMORY.md),
 *   parses YAML frontmatter (name, description, metadata.type), groups by project.
 */

import { readdirSync, readFileSync, lstatSync, readlinkSync, createReadStream, existsSync } from 'fs';
import { readdir, stat } from 'fs/promises';
import { createInterface } from 'readline';
import { homedir } from 'os';
import { join } from 'path';
import { projectsRoot } from './paths';

const SKILLS_DIR = join(homedir(), '.claude', 'skills');
const PROJECTS_DIR = join(homedir(), '.claude', 'projects');

/** Days window for "recent" count (mirrors skill_usage.py default). */
const RECENT_DAYS = 30;

/** Max JSONL files per project slug dir (recursive) for usage-count scan. */
const MAX_FILES_PER_PROJECT = 20;

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export interface SkillInfo {
	/** Directory entry name under ~/.claude/skills/. */
	name: string;
	/** Flattened description from SKILL.md frontmatter; falls back to first # heading. */
	description: string;
	symlink: boolean;
	/** Resolved symlink target path (null if not a symlink or read failed). */
	symlinkTarget: string | null;
	/** Lifetime invocations deduped on tool-use id (capped-scan). */
	totalCount: number;
	/** Invocations within the last RECENT_DAYS days. */
	recentCount: number;
	/** True when totalCount === 0 — possible dead weight. */
	stale: boolean;
}

export interface MemoryEntry {
	fileName: string;
	/** name from frontmatter (falls back to filename stem). */
	name: string;
	/** description from frontmatter. */
	description: string;
	/** metadata.type from frontmatter; prefix-inferred as fallback. */
	type: string;
	/** Full body text after the closing --- delimiter. */
	body: string;
}

export interface MemoryScope {
	/** Decoded display name (e.g. "homeassistant-config"). */
	project: string;
	projectSlug: string;
	entries: MemoryEntry[];
}

export interface SkillsSummary {
	skills: SkillInfo[];
	memory: MemoryScope[];
	/** True when at least one project dir was capped — counts are from recent sessions only. */
	usageCapped: boolean;
	/** Total JSONL files actually scanned for usage counts. */
	scannedFiles: number;
}

// ---------------------------------------------------------------------------
// Frontmatter parser
// ---------------------------------------------------------------------------

/**
 * Parse the minimal YAML frontmatter fields we need from a markdown file.
 *
 * Handles three description shapes seen in the real corpus:
 *   1. Folded scalar:  description: >\n  line1\n  line2  (SKILL.md style)
 *   2. Quoted string:  description: "long inline..."  (cache-check style)
 *   3. Plain inline:   description: short text  (chief/memory file style)
 *
 * Also extracts metadata.type from the nested mapping:
 *   metadata:\n  node_type: memory\n  type: user
 *
 * Falls back to the first # heading for description when frontmatter has none.
 */
function parseFrontmatter(text: string): { name: string; description: string; type: string } {
	const result = { name: '', description: '', type: '' };

	if (!text.startsWith('---')) {
		const h = text.match(/^#\s+(.+)/m);
		if (h) result.description = h[1].trim();
		return result;
	}

	// Locate closing ---
	const fmEnd = text.indexOf('\n---', 3);
	const fmBlock = fmEnd !== -1 ? text.slice(4, fmEnd) : text.slice(4);
	const afterFm = fmEnd !== -1 ? text.slice(fmEnd + 4) : '';

	const lines = fmBlock.split('\n');
	let collecting: 'description' | null = null;
	const collectedParts: string[] = [];
	let inMetadata = false;

	const flush = () => {
		if (collecting) {
			result[collecting] = collectedParts.join(' ').trim();
			collecting = null;
			collectedParts.length = 0;
		}
	};

	for (const line of lines) {
		// If collecting a block scalar, gather indented continuation lines
		if (collecting) {
			if (/^  /.test(line)) {
				const t = line.trim();
				if (t) collectedParts.push(t);
				continue;
			}
			flush();
		}

		// If inside a metadata: mapping, look for the nested type: key
		if (inMetadata && /^  /.test(line)) {
			const m = line.match(/^\s+type:\s+(\S+)/);
			if (m) result.type = m[1];
			continue;
		}

		// Top-level key (must start at column 0, no leading whitespace)
		const m = line.match(/^([a-zA-Z][\w-]*):\s*(.*)/);
		if (!m) {
			inMetadata = false;
			continue;
		}

		inMetadata = false;
		const key = m[1];
		let val = m[2].trim();

		if (key === 'metadata') {
			inMetadata = true;
			continue;
		}

		if (key === 'description') {
			if (val === '>' || val === '|' || val === '') {
				// Block scalar — accumulate indented lines that follow
				collecting = 'description';
				collectedParts.length = 0;
			} else {
				// Strip YAML quotes if present
				if (
					(val.startsWith('"') && val.endsWith('"')) ||
					(val.startsWith("'") && val.endsWith("'"))
				) {
					val = val.slice(1, -1);
				}
				result.description = val;
			}
		} else if (key === 'name') {
			result.name = val;
		}
	}

	flush();

	// Fallback: use the first # heading from the body when frontmatter has no description
	if (!result.description) {
		const h = afterFm.match(/^#\s+(.+)/m);
		if (h) result.description = h[1].trim();
	}

	return result;
}

// ---------------------------------------------------------------------------
// Project slug → display name (mirrors sessions.ts)
// ---------------------------------------------------------------------------

function decodeProjectName(slug: string): string {
	const projectsBase = projectsRoot();
	const slugBase = projectsBase.replace(/\//g, '-');
	if (slug === slugBase) return '(root)';
	if (slug.startsWith(slugBase + '-')) return slug.slice(slugBase.length + 1);
	return slug;
}

// ---------------------------------------------------------------------------
// Skills reader
// ---------------------------------------------------------------------------

function readSkills(): SkillInfo[] {
	const skills: SkillInfo[] = [];

	let entries: string[];
	try {
		entries = readdirSync(SKILLS_DIR);
	} catch {
		return skills;
	}

	for (const name of entries.sort()) {
		const skillPath = join(SKILLS_DIR, name);

		let symlink = false;
		let symlinkTarget: string | null = null;
		try {
			const lst = lstatSync(skillPath);
			if (lst.isSymbolicLink()) {
				symlink = true;
				try {
					symlinkTarget = readlinkSync(skillPath, 'utf8');
				} catch {
					// leave null
				}
			}
		} catch {
			continue;
		}

		// Parse SKILL.md for name/description
		const skillMd = join(skillPath, 'SKILL.md');
		let description = '';
		try {
			const text = readFileSync(skillMd, 'utf8');
			const parsed = parseFrontmatter(text);
			description = parsed.description;
		} catch {
			// SKILL.md missing or unreadable; description stays ''
		}

		skills.push({
			name,
			description,
			symlink,
			symlinkTarget,
			totalCount: 0, // populated by scanUsageCounts()
			recentCount: 0,
			stale: true
		});
	}

	return skills;
}

// ---------------------------------------------------------------------------
// JSONL usage-count scanner (mirrors skill_usage.py lines 56–103)
// ---------------------------------------------------------------------------

/** Recursively enumerate *.jsonl files in a directory with their mtimes. */
async function findJsonlFiles(dir: string): Promise<{ path: string; mtime: number }[]> {
	const result: { path: string; mtime: number }[] = [];

	const scan = async (d: string) => {
		let entries: string[];
		try {
			entries = await readdir(d);
		} catch {
			return;
		}
		for (const entry of entries) {
			const full = join(d, entry);
			let st;
			try {
				st = await stat(full);
			} catch {
				continue;
			}
			if (st.isDirectory()) {
				await scan(full);
			} else if (entry.endsWith('.jsonl')) {
				result.push({ path: full, mtime: st.mtimeMs });
			}
		}
	};

	await scan(dir);
	return result;
}

async function scanUsageCounts(): Promise<{
	counts: Map<string, { total: number; recent: number }>;
	capped: boolean;
	scannedFiles: number;
}> {
	const counts = new Map<string, { total: number; recent: number }>();
	// Dedup on tool-use id — mirrors skill_seen in skill_usage.py lines 34, 87–95
	const seenIds = new Set<string>();
	const now = Date.now();
	const recentMs = RECENT_DAYS * 24 * 60 * 60 * 1000;

	let slugDirs: string[];
	try {
		slugDirs = await readdir(PROJECTS_DIR);
	} catch {
		return { counts, capped: false, scannedFiles: 0 };
	}

	let anyCapped = false;
	let totalScanned = 0;

	for (const slug of slugDirs) {
		const slugPath = join(PROJECTS_DIR, slug);
		let st;
		try {
			st = await stat(slugPath);
		} catch {
			continue;
		}
		if (!st.isDirectory()) continue;

		// Collect all *.jsonl files (recursive — subagent transcripts live in */subagents/)
		const files = await findJsonlFiles(slugPath);
		files.sort((a, b) => b.mtime - a.mtime); // newest first

		if (files.length > MAX_FILES_PER_PROJECT) anyCapped = true;
		const toScan = files.slice(0, MAX_FILES_PER_PROJECT);
		totalScanned += toScan.length;

		for (const { path: fp } of toScan) {
			try {
				const rl = createInterface({
					input: createReadStream(fp, { encoding: 'utf8' }),
					crlfDelay: Infinity
				});

				for await (const line of rl) {
					// Compact-JSON pre-filter (verified format 2026-07-02, no spaced variant)
					// [cite: skill_usage.py line 63]
					if (!line.includes('"name":"Skill"')) continue;

					let d: Record<string, unknown>;
					try {
						d = JSON.parse(line) as Record<string, unknown>;
					} catch {
						continue;
					}

					const msg = d.message as Record<string, unknown> | undefined;
					const content = msg?.content;
					if (!Array.isArray(content)) continue;

					const tsRaw = d.timestamp as string | undefined;
					let tsMs: number | null = null;
					if (tsRaw) {
						try {
							tsMs = new Date(tsRaw.replace('Z', '+00:00')).getTime();
						} catch {
							// leave null
						}
					}

					for (const block of content) {
						if (!block || typeof block !== 'object') continue;
						const b = block as Record<string, unknown>;
						if (b.type !== 'tool_use' || b.name !== 'Skill') continue;

						// Dedup on tool-use id [cite: skill_usage.py lines 87–95]
						const id = b.id as string | undefined;
						if (id && seenIds.has(id)) continue;
						if (id) seenIds.add(id);

						const inp = b.input as Record<string, unknown> | undefined;
						const skillName = inp?.skill as string | undefined;
						if (!skillName) continue;

						if (!counts.has(skillName)) {
							counts.set(skillName, { total: 0, recent: 0 });
						}
						const entry = counts.get(skillName)!;
						entry.total++;
						if (tsMs !== null && now - tsMs <= recentMs) {
							entry.recent++;
						}
					}
				}
			} catch {
				// skip unreadable or truncated file
			}
		}
	}

	return { counts, capped: anyCapped, scannedFiles: totalScanned };
}

// ---------------------------------------------------------------------------
// Memory reader
// ---------------------------------------------------------------------------

function readMemory(): MemoryScope[] {
	const scopes: MemoryScope[] = [];

	let slugDirs: string[];
	try {
		slugDirs = readdirSync(PROJECTS_DIR);
	} catch {
		return scopes;
	}

	for (const slug of slugDirs.sort()) {
		const memDir = join(PROJECTS_DIR, slug, 'memory');
		if (!existsSync(memDir)) continue;

		let memFiles: string[];
		try {
			memFiles = readdirSync(memDir).filter((f) => f.endsWith('.md') && f !== 'MEMORY.md');
		} catch {
			continue;
		}

		const entries: MemoryEntry[] = [];

		for (const fileName of memFiles.sort()) {
			try {
				const text = readFileSync(join(memDir, fileName), 'utf8');
				const parsed = parseFrontmatter(text);

				// Infer type from filename prefix when frontmatter metadata.type is absent
				let type = parsed.type;
				if (!type) {
					const prefix = fileName.split('_')[0];
					if (['user', 'feedback', 'project', 'reference'].includes(prefix)) {
						type = prefix;
					} else {
						type = 'other';
					}
				}

				// Extract body: everything after the closing --- delimiter
				let body = '';
				if (text.startsWith('---')) {
					const fmEnd = text.indexOf('\n---', 3);
					if (fmEnd !== -1) {
						body = text.slice(fmEnd + 4).trim();
					}
				} else {
					body = text.trim();
				}

				entries.push({
					fileName,
					name: parsed.name || fileName.replace(/\.md$/, '').replace(/_/g, '-'),
					description: parsed.description,
					type,
					body
				});
			} catch {
				// skip unreadable
			}
		}

		if (entries.length > 0) {
			scopes.push({
				project: decodeProjectName(slug),
				projectSlug: slug,
				entries
			});
		}
	}

	return scopes;
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

/** Read skills, memory, and usage counts. Called from +page.server.ts. */
export async function getSkills(): Promise<SkillsSummary> {
	// Skills and memory are synchronous reads (small bounded files)
	const skills = readSkills();
	const memory = readMemory();

	// Usage-count scan is async (JSONL streams)
	const { counts, capped, scannedFiles } = await scanUsageCounts();

	// Merge counts into skills array
	for (const skill of skills) {
		const c = counts.get(skill.name);
		if (c) {
			skill.totalCount = c.total;
			skill.recentCount = c.recent;
			skill.stale = c.total === 0;
		}
	}

	return { skills, memory, usageCapped: capped, scannedFiles };
}
