/**
 * limits.ts — plan usage windows (5-hour block / weekly all-models / weekly
 * model-scoped) from the same OAuth usage endpoint Claude Code's /usage screen
 * reads.
 *
 * SECURITY: the OAuth access token is read from ~/.claude/.credentials.json at
 * request time and used only in the Authorization header — never logged, never
 * returned to the client. Claude Code owns refreshing that file; when the token
 * is expired/unreadable this module degrades to { available: false }.
 *
 * Endpoint is UNDOCUMENTED (research-preview adjacent) — same churn posture as
 * the Remote Control seam: isolated here, one module, degrade gracefully.
 */

// @ts-ignore — no @types/node in this project (baseline; see CLAUDE.md scope note)
import { readFile, writeFile, mkdir } from 'fs/promises';
// @ts-ignore
import { homedir } from 'os';
// @ts-ignore
import { join, dirname } from 'path';

declare const process: any;

export interface LimitWindow {
	kind: string; // 'session' | 'weekly_all' | 'weekly_scoped'
	label: string; // display: '5H BLOCK' | 'WEEK' | model display name
	percent: number;
	resetsAt: string; // ISO
	severity: string;
	isActive: boolean;
}

export interface LimitsSummary {
	available: boolean;
	fetchedAt: number;
	windows: LimitWindow[];
}

// cache holds the last GOOD result only — a transient upstream failure must
// never blank the strip for a whole TTL (Doug hit exactly that post-deploy).
// Last-good also persists to disk so a deploy-restart starts warm: the
// upstream endpoint 429s under pressure, and an in-memory-only cache dies
// with every restart — exactly when Doug is looking.
let cache: LimitsSummary | null = null;
let lastAttempt = 0;
let nextRetryMs = 5_000;
let diskTried = false;
const TTL_MS = 60_000;
const DISK_PATH = join(process.cwd(), 'var', 'limits-lastgood.json');

async function warmFromDisk(): Promise<void> {
	diskTried = true;
	try {
		const d = JSON.parse(await readFile(DISK_PATH, 'utf8'));
		if (d?.available && Array.isArray(d.windows)) {
			cache = { ...d, fetchedAt: 0 }; // stale → refresh attempted immediately
		}
	} catch {
		// no disk cache yet
	}
}

async function readToken(): Promise<string | null> {
	try {
		const raw = JSON.parse(
			await readFile(join(homedir(), '.claude', '.credentials.json'), 'utf8')
		);
		const c = raw.claudeAiOauth ?? raw;
		if (c.expiresAt && Date.now() > c.expiresAt) return null; // stale — let Claude Code refresh it
		return c.accessToken ?? null;
	} catch {
		return null;
	}
}

function labelFor(l: any): string {
	if (l.kind === 'session') return '5H BLOCK';
	if (l.kind === 'weekly_all') return 'WEEK';
	if (l.kind === 'weekly_scoped') {
		return (l.scope?.model?.display_name ?? 'MODEL').toUpperCase();
	}
	return String(l.kind ?? 'LIMIT').toUpperCase();
}

export async function getLimits(): Promise<LimitsSummary> {
	const now = Date.now();
	if (!cache && !diskTried) await warmFromDisk();
	if (cache && now - cache.fetchedAt < TTL_MS) return cache;
	// stale-or-missing cache, but we tried very recently: serve what we have
	if (now - lastAttempt < nextRetryMs) {
		return cache ?? { available: false, fetchedAt: now, windows: [] };
	}
	lastAttempt = now;

	const fail = (): LimitsSummary =>
		// serve last-good stale rather than blanking the strip
		cache ?? { available: false, fetchedAt: now, windows: [] };

	const token = await readToken();
	if (!token) return fail();

	try {
		const res = await fetch('https://api.anthropic.com/api/oauth/usage', {
			headers: {
				Authorization: `Bearer ${token}`,
				'anthropic-beta': 'oauth-2025-04-20'
			}
		});
		if (!res.ok) {
			// rate-limited: hammering makes it worse — back way off
			nextRetryMs = res.status === 429 ? 60_000 : 5_000;
			return fail();
		}
		const body: any = await res.json();
		const windows: LimitWindow[] = (body.limits ?? [])
			.filter((l: any) => l && typeof l.percent === 'number' && l.resets_at)
			.map((l: any) => ({
				kind: String(l.kind ?? ''),
				label: labelFor(l),
				percent: l.percent,
				resetsAt: l.resets_at,
				severity: String(l.severity ?? 'normal'),
				isActive: Boolean(l.is_active)
			}));
		if (windows.length === 0) return fail();
		cache = { available: true, fetchedAt: Date.now(), windows };
		nextRetryMs = 5_000;
		// fire-and-forget disk write; restarts start warm
		mkdir(dirname(DISK_PATH), { recursive: true })
			.then(() => writeFile(DISK_PATH, JSON.stringify(cache), 'utf8'))
			.catch(() => {});
		return cache;
	} catch {
		return fail();
	}
}
