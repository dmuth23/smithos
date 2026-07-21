<script lang="ts">
	import '$lib/cockpit/tokens.css';
	import { goto } from '$app/navigation';
	import { fly } from 'svelte/transition';
	import { greetingFor } from '$lib/cockpit/mockups/mock-data';

	type SearchItem = {
		kind: string;
		label: string;
		sub: string;
		href: string | null;
		sessionPid?: number;
	};

	let estate: any = $state(null);
	let limits: any = $state(null);
	let now = $state(new Date());
	let query = $state('');
	let searchFocus = $state(false);

	// instant-paint-then-hydrate (#16): last good payload lives in localStorage;
	// paint it before the first fetch so a phone open never eats the spinner.
	// A dim "as of Xs ago" stamp marks the snapshot until live data lands.
	const SNAP_KEY = 'cockpit-snapshot-v1';
	let hydrated = $state(false);

	$effect(() => {
		try {
			const raw = localStorage.getItem(SNAP_KEY);
			if (raw && !estate) {
				const snap = JSON.parse(raw);
				if (snap?.estate) {
					estate = snap.estate;
					if (snap.limits) limits = snap.limits;
				}
			}
		} catch {
			// corrupt snapshot — fetch will replace it
		}
		const clock = setInterval(() => (now = new Date()), 1000);
		load(true);
		loadLimits();
		const poll = setInterval(() => load(false), 12000);
		const limitsPoll = setInterval(loadLimits, 60000);
		return () => {
			clearInterval(clock);
			clearInterval(poll);
			clearInterval(limitsPoll);
		};
	});

	async function load(visit: boolean) {
		try {
			const r = await fetch(`/api/estate${visit ? '?visit=1' : ''}`);
			if (r.ok) {
				estate = await r.json();
				hydrated = true;
				try {
					localStorage.setItem(SNAP_KEY, JSON.stringify({ estate, limits }));
				} catch {
					// storage full/denied — instant paint just won't happen next open
				}
			}
		} catch {
			// keep last snapshot on transient failure
		}
	}

	// stale-stamp: how old is what's on screen (server clock at snapshot time)
	const snapAgo = $derived.by(() => {
		if (hydrated || !estate?.now) return null;
		const s = Math.max(0, Math.round((now.getTime() - estate.now) / 1000));
		if (s < 5) return null;
		if (s < 90) return `${s}s`;
		if (s < 3600) return `${Math.round(s / 60)}m`;
		return `${Math.round(s / 3600)}h`;
	});

	async function loadLimits() {
		try {
			const r = await fetch('/api/limits');
			if (r.ok) {
				limits = await r.json();
				return;
			}
		} catch {
			// keep last snapshot
		}
		// first load hit a deploy-restart window → strip would hide for a full
		// poll cycle; retry fast until we have SOMETHING to show
		if (!limits) setTimeout(loadLimits, 5000);
	}

	function resetInfo(iso: string): { countdown: string; ends: string } {
		const ms = Date.parse(iso) - now.getTime();
		const s = Math.max(0, Math.floor(ms / 1000));
		const d = Math.floor(s / 86400);
		const h = Math.floor((s % 86400) / 3600);
		const m = Math.floor((s % 3600) / 60);
		const countdown = d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m`;
		const end = new Date(iso);
		const sameDay = end.toDateString() === now.toDateString();
		const time = end.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
		const ends = sameDay ? time : `${end.toLocaleDateString('en-US', { weekday: 'short' })} ${time}`;
		return { countdown, ends };
	}

	// color by what's LEFT, tiered like the cache chips (Doug 2026-07-19)
	function remColor(w: any): string {
		const rem = Math.max(0, 100 - w.percent);
		if (rem <= 20) return '#f87171';
		if (rem <= 50 || w.severity !== 'normal') return '#fbbf24';
		return 'var(--c-ok)';
	}

	const clock = $derived(
		now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
	);

	const results = $derived.by((): SearchItem[] => {
		if (!estate || !query.trim()) return [];
		const q = query.trim().toLowerCase();
		return (estate.search as SearchItem[])
			.map((it) => {
				const l = it.label.toLowerCase();
				let score = -1;
				if (l === q) score = 100;
				else if (l.startsWith(q)) score = 60;
				else if (l.includes(q)) score = 30;
				else if (it.sub.toLowerCase().includes(q)) score = 10;
				return { it, score };
			})
			.filter((r) => r.score >= 0)
			.sort((a, b) => b.score - a.score)
			.slice(0, 8)
			.map((r) => r.it);
	});

	function pick(it: SearchItem) {
		query = '';
		searchFocus = false;
		if (it.sessionPid != null) {
			document.getElementById(`sess-${it.sessionPid}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
		} else if (it.href) {
			goto(it.href);
		}
	}

	function haptic() {
		// Android spark: crisp tick on session taps; silently absent elsewhere
		(navigator as any).vibrate?.(8);
	}

	// JUMP-IN seam: branded interstitial → exact-session Remote Control URL
	// (rcUrl from the transcript; session-list fallback per R-CHURN)
	let jumping: { name: string; url: string; exact: boolean } | null = $state(null);

	function jumpIn(e: Event, s: any) {
		e.preventDefault();
		haptic();
		// navigation target must be claude.ai — rcUrl derives from transcript data
		const exact = typeof s.rcUrl === 'string' && s.rcUrl.startsWith('https://claude.ai/');
		const url = exact ? s.rcUrl : 'https://claude.ai/code';
		jumping = { name: s.name, url, exact };
		setTimeout(() => {
			window.location.href = url;
			// if the OS hands off to the Claude app, this page survives — clear the veil
			setTimeout(() => (jumping = null), 2500);
		}, 750);
	}

	const sinceLabel = $derived.by(() => {
		if (!estate?.delta?.sinceTs) return null;
		const s = Math.round((estate.now - estate.delta.sinceTs) / 1000);
		if (s < 90) return 'moments ago';
		if (s < 3600) return `${Math.round(s / 60)}m ago`;
		if (s < 86400) return `${Math.round(s / 3600)}h ago`;
		return `${Math.round(s / 86400)}d ago`;
	});

	// prompt cache on this harness lives ~60 min from last activity
	// (CACHE-HYGIENE.md); the chip is Doug's "respond before it goes cold" clock.
	// Tiers: >30m calm green · 10–30m amber · <10m red + pulse · cold grey.
	function cacheChip(
		mtimeAgoS: number | null
	): { label: string; fg: string; bg: string; urgent: boolean } | null {
		if (mtimeAgoS == null) return null;
		const remS = 3600 - mtimeAgoS;
		if (remS <= 0)
			return { label: 'cache cold', fg: 'var(--c-ink-2)', bg: 'rgba(255,255,255,0.04)', urgent: false };
		const label = `cache ${Math.max(1, Math.floor(remS / 60))}m`;
		if (remS <= 600)
			return { label, fg: '#f87171', bg: 'rgba(248,113,113,0.16)', urgent: true };
		if (remS <= 1800)
			return { label, fg: '#fbbf24', bg: 'rgba(251,191,36,0.14)', urgent: false };
		return { label, fg: 'var(--c-ok)', bg: 'var(--c-ok-dim)', urgent: false };
	}

	const KIND_GLYPH: Record<string, string> = {
		session: '⌬',
		project: '◈',
		skill: '⬡',
		effort: '◇',
		action: '⚡'
	};

	// five-state vocabulary (steal list #4): Working/Blocked/Idle live here,
	// Done is the recents fold, Dead only when detectable (not yet).
	const STATE_LABEL: Record<string, string> = {
		'needs-you': 'BLOCKED',
		running: 'WORKING',
		idle: 'IDLE'
	};

	// context growing faster than this = runaway loop candidate (#12)
	const RUNAWAY_TPM = 25000;
	const runaway = (s: any) => s.tokPerMin != null && s.tokPerMin > RUNAWAY_TPM;

	// heartbeat color: state-tinted (amber stays needs-you-only per frozen rule);
	// the polyline itself comes from the shared sparkPts (stat-atom section).
	const sparkColor = (s: any) =>
		s.state === 'needs-you' ? 'var(--c-accent)' : s.state === 'running' ? 'var(--c-ok)' : 'var(--c-ink-2)';

	// tap-to-flip dossier: pid set survives the 12s poll (cards are keyed by pid)
	let flipped = $state(new Set<number>());
	function toggleFlip(pid: number) {
		const n = new Set(flipped);
		if (n.has(pid)) n.delete(pid);
		else n.add(pid);
		flipped = n;
	}

	// dossier back actions: manual rename + two-tap kill
	let renameDraft = $state<Record<number, string>>({});
	let renameSaved = $state<number | null>(null);
	async function saveRename(e: Event, s: any) {
		e.stopPropagation();
		const name = renameDraft[s.pid]?.trim();
		if (!s.sessionId || !name || name === s.name) return;
		try {
			await fetch(`/api/sessions/${s.sessionId}/name`, {
				method: 'PUT',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ name })
			});
			renameSaved = s.pid;
			setTimeout(() => (renameSaved = null), 1500);
			load(false);
		} catch {
			// transient — field keeps the draft, retry is another tap
		}
	}
	let killArmed = $state(new Set<number>());
	async function killSession(e: Event, s: any) {
		e.stopPropagation();
		if (!killArmed.has(s.pid)) {
			// first tap only ARMS — killing a session must never be one mis-tap
			const n = new Set(killArmed);
			n.add(s.pid);
			killArmed = n;
			setTimeout(() => {
				const m = new Set(killArmed);
				m.delete(s.pid);
				killArmed = m;
			}, 4000);
			return;
		}
		try {
			await fetch(`/api/live/${s.pid}/kill`, { method: 'POST' });
		} catch {
			// endpoint refused / transient — card state on next poll tells the truth
		}
		const m = new Set(killArmed);
		m.delete(s.pid);
		killArmed = m;
		load(false);
	}

	// ✦ callsign: one tap → dispatch run reads the transcript, coins the title.
	// Local busy set bridges the gap until the next poll reports the pending run.
	let callsignBusy = $state(new Set<string>());
	async function callsign(e: Event, s: any) {
		e.stopPropagation();
		if (!s.sessionId) return;
		const n = new Set(callsignBusy);
		n.add(s.sessionId);
		callsignBusy = n;
		try {
			await fetch(`/api/sessions/${s.sessionId}/callsign`, { method: 'POST' });
		} catch {
			// dispatch off / transient — button simply stays; next tap retries
			const m = new Set(callsignBusy);
			m.delete(s.sessionId);
			callsignBusy = m;
		}
	}

	// grouped board (#6): collapsible section per launch source; DOM keyed by
	// source so a user's collapse survives the 12s poll re-render
	const SOURCE_META: Record<string, { label: string; hint: string }> = {
		tmux: { label: 'TERMINAL', hint: 'attachable' },
		desk: { label: 'DESK', hint: 'plain terminal' },
		cockpit: { label: 'COCKPIT', hint: 'dispatched' }
	};
	const groups = $derived.by(() => {
		if (!estate) return [];
		// STABLE order: blocked first, runaway second — everything else holds
		// a fixed pid order so cards stop shuffling on every poll (Doug)
		const rank = (s: any) => (s.state === 'needs-you' ? 0 : runaway(s) ? 1 : 2);
		return ['tmux', 'desk', 'cockpit']
			.map((src) => ({
				src,
				...SOURCE_META[src],
				sessions: (estate.sessions as any[])
					.filter((s) => s.source === src)
					.sort((a, b) => rank(a) - rank(b) || a.pid - b.pid)
			}))
			.filter((g) => g.sessions.length > 0);
	});

	// stat-atom sparkline: last 12 KPI samples → polyline points (56×14 box)
	function sparkPts(vals: number[]): string {
		if (vals.length < 2) return '';
		const max = Math.max(...vals);
		const min = Math.min(...vals);
		const span = max - min || 1;
		return vals
			.map((v, i) => `${((i / (vals.length - 1)) * 56).toFixed(1)},${(13 - ((v - min) / span) * 11).toFixed(1)}`)
			.join(' ');
	}
	function kpiSeries(key: string): number[] {
		return ((estate?.kpiHistory ?? []) as any[]).slice(-12).map((k) => k[key] ?? 0);
	}
	// the 5h block is the cap that bites intra-day — it feeds the % LEFT atom
	const blockWindow = $derived.by(() => {
		if (!limits?.available) return null;
		const ws = limits.windows as any[];
		return ws.find((w) => /5\s*h/i.test(w.label)) ?? ws[0] ?? null;
	});

	let copiedId: string | null = $state(null);
	async function copyResume(r: any) {
		try {
			await navigator.clipboard.writeText(`claude --resume ${r.sessionId}`);
			copiedId = r.sessionId;
			setTimeout(() => (copiedId = null), 1500);
		} catch {
			// clipboard denied — no-op
		}
	}
</script>

<svelte:head>
	<title>Agentic OS · Cockpit</title>
	<meta name="theme-color" content="#0a0b0e" />
</svelte:head>

<div class="min-h-dvh c-orbs c-grid-tex px-4 pb-16 pt-4" style="color: var(--c-ink-0);">
	<!-- sticky needs-you badge: cards scroll away on a phone, the count must not.
	     Renders only when something is blocked — the amber earns its place. -->
	{#if estate && estate.counts.needsYou > 0 && !jumping}
		<button
			onclick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
			class="fixed right-3 top-3 z-40 rounded-full px-3 py-1.5 text-xs font-semibold"
			style="font-family: var(--c-mono); color: var(--c-accent); background: rgba(20,16,8,0.85);
			       border: 1px solid rgba(255,176,32,0.5); backdrop-filter: blur(8px);
			       animation: c-attention 1.5s ease-in-out infinite;"
		>
			◉ {estate.counts.needsYou}
		</button>
	{/if}
	<!-- greeting -->
	<div class="flex items-baseline justify-between">
		<div>
			<div class="text-lg font-medium">{greetingFor(now, estate?.owner)}</div>
			<div class="text-[0.6rem] tracking-[0.25em]" style="color: var(--c-ink-2);">AGENTIC OS · COCKPIT</div>
		</div>
		<div class="text-right">
			<div class="text-sm" style="font-family: var(--c-mono); color: var(--c-ink-1);">{clock}</div>
			{#if snapAgo}
				<div class="text-[0.55rem]" style="font-family: var(--c-mono); color: var(--c-ink-2);">
					as of {snapAgo} ago
				</div>
			{/if}
		</div>
	</div>

	{#if estate}
		<!-- usage windows FIRST (Doug: reset timers carry the most value) -->
		{#if limits?.available}
			<div class="c-glass mt-4 px-4 py-3">
				<div class="grid grid-cols-3 gap-3">
					{#each limits.windows as w (w.kind + w.label)}
						{@const ri = resetInfo(w.resetsAt)}
						<div>
							<div class="text-[0.6rem]" style="font-family: var(--c-mono); color: var(--c-ink-2);">
								{w.label}
							</div>
							<!-- countdown left, %-REMAINING right — equal billing, color = what's left -->
							<div class="mt-1 flex items-baseline justify-between">
								<span class="text-lg font-semibold tabular-nums" style="font-family: var(--c-mono); color: {w.isActive ? 'var(--c-ink-0)' : 'var(--c-ink-1)'};">
									{ri.countdown}
								</span>
								<span class="text-lg font-semibold tabular-nums" style="font-family: var(--c-mono); color: {remColor(w)};">
									{Math.max(0, 100 - w.percent)}%
								</span>
							</div>
							<div class="mt-0.5 h-1 overflow-hidden rounded-full" style="background: rgba(255,255,255,0.06);">
								<div
									class="h-full rounded-full"
									style="width: {Math.min(100, w.percent)}%; background: {remColor(w)}; transition: width 0.6s;"
								></div>
							</div>
							<div class="mt-1 flex items-baseline justify-between text-[0.55rem]" style="font-family: var(--c-mono); color: var(--c-ink-2);">
								<span>{w.percent}% used</span>
								<span>resets {ri.ends}</span>
							</div>
						</div>
					{/each}
				</div>
			</div>
		{:else}
			<!-- usage feed down (429 backoff / no cache yet): hold the strip at zero,
			     never blank it — a vanishing instrument reads as a broken cockpit -->
			<div class="c-glass mt-4 px-4 py-3">
				<div class="grid grid-cols-3 gap-3">
					{#each ['5H BLOCK', 'WEEK', 'MODEL'] as label (label)}
						<div style="opacity: 0.55;">
							<div class="text-[0.6rem]" style="font-family: var(--c-mono); color: var(--c-ink-2);">
								{label}
							</div>
							<div class="mt-1 flex items-baseline justify-between">
								<span class="text-lg font-semibold tabular-nums" style="font-family: var(--c-mono); color: var(--c-ink-2);">
									--:--
								</span>
								<span class="text-lg font-semibold tabular-nums" style="font-family: var(--c-mono); color: var(--c-ink-2);">
									—%
								</span>
							</div>
							<div class="mt-0.5 h-1 overflow-hidden rounded-full" style="background: rgba(255,255,255,0.06);"></div>
							<div class="mt-1 flex items-baseline justify-between text-[0.55rem]" style="font-family: var(--c-mono); color: var(--c-ink-2);">
								<span>0% used</span>
								<span>awaiting usage feed</span>
							</div>
						</div>
					{/each}
				</div>
			</div>
		{/if}

		<!-- THE KPI row (#5) — fixed five-atom grammar: sessions · blocked ·
		     % left · burn · runs-24h. Stat-atom = label + compact value +
		     micro-sparkline; value wears ink, flips status color only with an
		     icon beside it (never color-alone). -->
		<div class="mt-2.5 grid grid-cols-5 gap-1.5">
			<div class="c-glass px-1.5 py-2.5 text-center">
				<div class="text-[0.5rem] tracking-[0.15em]" style="color: var(--c-ink-2);">SESSIONS</div>
				<div class="mt-0.5 text-lg font-semibold" style="font-family: var(--c-mono);">{estate.counts.total}</div>
				<svg width="56" height="14" class="mx-auto block" aria-hidden="true">
					<polyline points={sparkPts(kpiSeries('total'))} fill="none" stroke="rgba(139,144,160,0.45)" stroke-width="1.5" stroke-linejoin="round" />
				</svg>
				<div class="text-[0.5rem]" style="color: var(--c-ink-2);">{estate.counts.running} working</div>
			</div>
			<div class="c-glass px-1.5 py-2.5 text-center {estate.counts.needsYou > 0 ? 'c-need-card' : ''}">
				<div class="text-[0.5rem] tracking-[0.15em]" style="color: var(--c-ink-2);">BLOCKED</div>
				<div
					class="mt-0.5 text-lg font-semibold"
					style="font-family: var(--c-mono); color: {estate.counts.needsYou > 0 ? 'var(--c-accent)' : 'var(--c-ink-0)'};"
				>
					{#if estate.counts.needsYou > 0}◉ {/if}{estate.counts.needsYou}
				</div>
				<svg width="56" height="14" class="mx-auto block" aria-hidden="true">
					<polyline points={sparkPts(kpiSeries('needsYou'))} fill="none" stroke="rgba(139,144,160,0.45)" stroke-width="1.5" stroke-linejoin="round" />
				</svg>
				<div class="text-[0.5rem]" style="color: var(--c-ink-2);">{estate.counts.needsYou > 0 ? 'answer them' : 'all clear'}</div>
			</div>
			<a href="/usage" class="c-glass px-1.5 py-2.5 text-center no-underline" style="color: var(--c-ink-0);">
				<div class="text-[0.5rem] tracking-[0.15em]" style="color: var(--c-ink-2);">% LEFT</div>
				{#if blockWindow}
					<div class="mt-0.5 text-lg font-semibold tabular-nums" style="font-family: var(--c-mono); color: {remColor(blockWindow)};">
						{Math.max(0, 100 - blockWindow.percent)}%
					</div>
					<div class="mx-auto mt-1 h-1 w-[56px] overflow-hidden rounded-full" style="background: rgba(255,255,255,0.06);">
						<div class="h-full rounded-full" style="width: {Math.min(100, blockWindow.percent)}%; background: {remColor(blockWindow)};"></div>
					</div>
					<div class="mt-1 text-[0.5rem]" style="color: var(--c-ink-2);">5h block</div>
				{:else}
					<div class="mt-0.5 text-lg font-semibold" style="font-family: var(--c-mono); color: var(--c-ink-2);">—</div>
					<div class="mt-[18px] text-[0.5rem]" style="color: var(--c-ink-2);">no feed</div>
				{/if}
			</a>
			<div class="c-glass px-1.5 py-2.5 text-center">
				<div class="text-[0.5rem] tracking-[0.15em]" style="color: var(--c-ink-2);">BURN</div>
				<div class="mt-0.5 text-lg font-semibold tabular-nums" style="font-family: var(--c-mono);">
					${estate.burnUsdPerHr >= 10 ? estate.burnUsdPerHr.toFixed(0) : estate.burnUsdPerHr.toFixed(2)}
				</div>
				<svg width="56" height="14" class="mx-auto block" aria-hidden="true">
					<polyline points={sparkPts(kpiSeries('burn'))} fill="none" stroke="rgba(139,144,160,0.45)" stroke-width="1.5" stroke-linejoin="round" />
				</svg>
				<div class="text-[0.5rem]" style="color: var(--c-ink-2);">est /hr</div>
			</div>
			<a href="/dispatch" class="c-glass px-1.5 py-2.5 text-center no-underline" style="color: var(--c-ink-0);">
				<div class="text-[0.5rem] tracking-[0.15em]" style="color: var(--c-ink-2);">RUNS 24H</div>
				<div class="mt-0.5 text-lg font-semibold" style="font-family: var(--c-mono);">
					{estate.tiles.runs24hOk}<span class="text-xs" style="color: var(--c-ok);">✓</span>
				</div>
				<div class="mt-[16px] text-[0.5rem]" style="color: {estate.tiles.runs24hFailed > 0 ? 'var(--c-accent)' : 'var(--c-ink-2)'};">
					{estate.tiles.runs24hFailed > 0 ? `${estate.tiles.runs24hFailed} failed` : 'none failed'}
				</div>
			</a>
		</div>

		<!-- command field -->
		<div class="relative mt-3">
			<div
				class="c-glass flex items-center gap-3 px-4 py-3.5"
				style="box-shadow: 0 14px 40px -12px rgba(0,0,0,0.7), 0 0 0 1px rgba(99,102,241,0.12);"
			>
				<span style="color: var(--c-ink-2);">⌘</span>
				<input
					bind:value={query}
					onfocus={() => (searchFocus = true)}
					onblur={() => setTimeout(() => (searchFocus = false), 150)}
					placeholder="Jump to a session, project, skill…"
					class="w-full bg-transparent text-sm outline-none"
					style="color: var(--c-ink-0);"
				/>
			</div>
			{#if searchFocus && results.length > 0}
				<div
					class="absolute inset-x-0 top-full z-20 mt-1 overflow-hidden rounded-2xl"
					style="background: rgba(16,19,26,0.97); border: 1px solid var(--c-glass-border); backdrop-filter: blur(16px);"
				>
					{#each results as it}
						<button
							class="flex w-full items-center gap-3 px-4 py-2.5 text-left"
							onmousedown={() => pick(it)}
						>
							<span style="color: var(--c-ink-2);">{KIND_GLYPH[it.kind] ?? '·'}</span>
							<span class="text-sm" style="font-family: var(--c-mono);">{it.label}</span>
							<span class="ml-auto truncate pl-2 text-xs" style="color: var(--c-ink-2);">{it.sub}</span>
						</button>
					{/each}
				</div>
			{/if}
		</div>

		<!-- since you last opened -->
		{#if sinceLabel}
			<div
				class="c-glass mt-3 flex items-center gap-2 overflow-x-auto px-4 py-2.5 text-xs whitespace-nowrap"
				style="font-family: var(--c-mono);"
			>
				<span style="color: var(--c-ink-2);">SINCE {sinceLabel.toUpperCase()} →</span>
				{#if estate.delta.runsCompleted > 0}<span>{estate.delta.runsCompleted} runs done</span>{/if}
				{#if estate.delta.runsFailed > 0}<span style="color: var(--c-accent);">{estate.delta.runsFailed} failed</span>{/if}
				{#if estate.delta.newSessions.length > 0}<span>+{estate.delta.newSessions.length} session{estate.delta.newSessions.length > 1 ? 's' : ''}</span>{/if}
				{#if estate.delta.goneSessions.length > 0}<span>−{estate.delta.goneSessions.length} ended</span>{/if}
				{#if estate.delta.spentUsdEst != null}<span>~${estate.delta.spentUsdEst.toFixed(2)} spent</span>{/if}
				{#if estate.delta.runsCompleted === 0 && estate.delta.runsFailed === 0 && estate.delta.newSessions.length === 0 && estate.delta.goneSessions.length === 0}
					<span style="color: var(--c-ink-1);">estate unchanged</span>
				{/if}
			</div>
		{/if}

		<!-- who needs me — session cards, grouped by launch source (#6).
		     <details> keyed by source: a collapse survives the poll re-render.
		     A collapsed group still shows its amber ◉ count in the summary. -->
		<div class="mt-5 text-[0.65rem] tracking-[0.25em]" style="color: var(--c-ink-2);">WHO NEEDS ME</div>
		{#if estate.sessions.length === 0}
			<div class="c-glass mt-2 px-4 py-4 text-sm" style="color: var(--c-ink-1);">
				No live sessions. The estate sleeps.
			</div>
		{/if}
		{#each groups as g (g.src)}
			{@const blocked = g.sessions.filter((s: any) => s.state === 'needs-you').length}
			<details class="mt-2" open>
				<summary
					class="flex cursor-pointer select-none items-center gap-2 px-1 py-1.5 text-[0.6rem] tracking-[0.2em]"
					style="font-family: var(--c-mono); color: var(--c-ink-2); list-style: none;"
				>
					<span class="c-caret" style="color: var(--c-ink-2);">▸</span>
					{g.label}
					<span style="color: rgba(139,144,160,0.5);">· {g.sessions.length} · {g.hint}</span>
					{#if blocked > 0}
						<span class="rounded-full px-1.5" style="color: var(--c-accent); background: var(--c-accent-dim);">◉ {blocked}</span>
					{/if}
				</summary>
				<div class="mt-1 space-y-2.5">
			{#each g.sessions as s (s.pid)}
				{@const agWorking = (s.agents ?? []).filter((a: any) => a.working).length}
				<div id="sess-{s.pid}" class="c-glass c-card3d px-4 py-3.5 {s.state === 'needs-you' ? 'c-need-card' : ''}">
				<div class="c-card-inner {flipped.has(s.pid) ? 'c-flipped-inner' : ''}">
				<div class="c-face">
					<div
						class="flex cursor-pointer items-center gap-2.5"
						role="button"
						tabindex="0"
						title="tap to flip — session dossier"
						onclick={() => toggleFlip(s.pid)}
						onkeydown={(e) => e.key === 'Enter' && toggleFlip(s.pid)}
					>
						<span class="relative inline-flex shrink-0 items-center justify-center">
							<span class="c-dot {s.state === 'needs-you' ? 'c-dot-need' : s.state === 'running' ? 'c-dot-run' : 'c-dot-idle'}"></span>
							{#if agWorking > 0}
								<!-- agent constellation: one moon per working subagent (max 3) -->
								{#each Array(Math.min(agWorking, 3)) as _, oi}
									<span class="c-orbit" style="animation-delay: {(-(oi * 2.8) / Math.min(agWorking, 3)).toFixed(2)}s;"><i></i></span>
								{/each}
							{/if}
						</span>
						<span class="truncate text-sm font-semibold" style="font-family: var(--c-mono);">{s.name}</span>
						{#if s.nameDerived && s.sessionId}
							{@const busy = s.callsignPending || callsignBusy.has(s.sessionId)}
							<!-- machine-made name → offer a callsign (dispatch names it) -->
							<button
								onclick={(e) => !busy && callsign(e, s)}
								class="shrink-0 rounded px-1.5 py-0.5 text-[0.6rem]"
								style="font-family: var(--c-mono); color: #a78bfa; background: rgba(167,139,250,0.12);
								       border: 1px solid rgba(167,139,250,0.3);
								       {busy ? 'animation: c-attention 1.5s ease-in-out infinite;' : ''}"
								title="dispatch a run to read this session and coin its name"
							>
								✦ {busy ? 'assigning…' : 'assign callsign'}
							</button>
						{/if}
						{#if s.kind === 'bg'}
							<!-- headless/app-bridge process (registry kind) -->
							<span class="shrink-0 rounded px-1 text-[0.55rem] tracking-wider" style="font-family: var(--c-mono); color: var(--c-ink-2); background: rgba(255,255,255,0.06);">BG</span>
						{/if}
						<span class="shrink-0 text-[0.55rem] tracking-wider" style="font-family: var(--c-mono); color: {s.state === 'needs-you' ? 'var(--c-accent)' : 'var(--c-ink-2)'};">
							{STATE_LABEL[s.state] ?? s.state}
						</span>
						{#if s.pulse && s.pulse.length > 1}
							<!-- heartbeat: token-velocity EKG, glows while working -->
							<svg
								class="ml-auto shrink-0"
								width="56"
								height="14"
								viewBox="0 0 56 14"
								aria-hidden="true"
								style="color: {sparkColor(s)}; opacity: {s.state === 'idle' ? 0.5 : 0.9};
								       {s.state === 'running' ? 'filter: drop-shadow(0 0 3px currentColor);' : ''}"
							>
								<polyline
									points={sparkPts(s.pulse)}
									fill="none"
									stroke="currentColor"
									stroke-width="1.5"
									stroke-linejoin="round"
									stroke-linecap="round"
								/>
							</svg>
							<span class="shrink-0 text-xs" style="font-family: var(--c-mono); color: var(--c-ink-2);">{s.uptime}</span>
						{:else}
							<span class="ml-auto shrink-0 text-xs" style="font-family: var(--c-mono); color: var(--c-ink-2);">{s.uptime}</span>
						{/if}
					</div>
					<div class="mt-1 flex items-center gap-2 pl-[1.15rem] text-xs" style="color: var(--c-ink-1);">
						<span class="truncate">{s.project} — {s.why}</span>
						<!-- chips may wrap to a second line on narrow phones rather than
						     shoving the why-text out (grader finding, 70-VERIFY-GRADE) -->
						<span class="ml-auto flex max-w-[70%] flex-wrap items-center justify-end gap-1.5">
							{#if runaway(s)}
								<!-- context growing hard — runaway-loop candidate (#12) -->
								<span class="rounded px-1.5 py-0.5 text-[0.6rem] font-semibold" style="font-family: var(--c-mono); color: #f87171; background: rgba(248,113,113,0.16);">
									▲ {Math.round(s.tokPerMin / 1000)}k/min
								</span>
							{/if}
							{#if s.conflictWith?.length > 0}
								<!-- conflict radar (#19): another live session in this dirty repo -->
								<span
									class="rounded px-1.5 py-0.5 text-[0.6rem]"
									style="font-family: var(--c-mono); color: var(--c-ink-0); background: rgba(255,255,255,0.08);"
									title={'shares repo with: ' + s.conflictWith.join(', ')}
								>
									⚠ shared repo
								</span>
							{/if}
							{#if s.diffAdd != null && (s.diffAdd > 0 || (s.diffDel ?? 0) > 0)}
								<!-- uncommitted churn in the session's project -->
								<span class="rounded px-1.5 py-0.5 text-[0.6rem]" style="font-family: var(--c-mono); background: rgba(255,255,255,0.04);">
									<span style="color: var(--c-ok);">+{s.diffAdd}</span>
									<span style="color: #f87171;">−{s.diffDel}</span>
								</span>
							{/if}
							{#if s.ctxTokens != null}
								<!-- context gauge: % when window known, raw tokens otherwise -->
								<span
									class="rounded px-1.5 py-0.5 text-[0.6rem]"
									style="font-family: var(--c-mono); background: rgba(255,255,255,0.04);
									       color: {s.ctxPct != null && s.ctxPct >= 85 ? '#f87171' : 'var(--c-ink-1)'};"
								>
									ctx {s.ctxPct != null ? `${s.ctxPct}%` : `${Math.round(s.ctxTokens / 1000)}k`}
								</span>
							{/if}
							{#if cacheChip(s.mtimeAgoS)}
								{@const chip = cacheChip(s.mtimeAgoS)}
								<span
									class="rounded px-1.5 py-0.5 text-[0.6rem] font-semibold"
									style="font-family: var(--c-mono);
									       color: {chip?.fg}; background: {chip?.bg};
									       {chip?.urgent ? 'animation: c-attention 1.5s ease-in-out infinite;' : ''}"
								>
									⏱ {chip?.label}
								</span>
							{/if}
						</span>
					</div>
					{#if s.promptPreview}
						<div
							class="mt-2 ml-[1.15rem] overflow-x-auto rounded-lg px-3 py-2 text-xs whitespace-nowrap"
							style="font-family: var(--c-mono); color: var(--c-accent); background: rgba(255,176,32,0.07); border: 1px solid rgba(255,176,32,0.2);"
						>
							{s.promptPreview}
						</div>
					{/if}
					{#if s.lastUserText}
						<div class="mt-1.5 ml-[1.15rem] flex gap-1.5 text-xs">
							<span class="shrink-0" style="font-family: var(--c-mono); color: #6366f1;">prompt</span>
							<span style="color: var(--c-ink-1); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;">{s.lastUserText}</span>
						</div>
					{/if}
					{#if s.lastText}
						<!-- last-words ticker: new text slides in as the session speaks;
						     blinking cursor while it's still working -->
						{#key s.lastText}
							<div class="mt-1 ml-[1.15rem] flex gap-1.5 text-xs" in:fly={{ y: 7, duration: 450 }}>
								<span class="shrink-0" style="font-family: var(--c-mono); color: var(--c-ink-2);">response</span>
								<span style="color: var(--c-ink-2); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;">“{s.lastText}”{#if s.state === 'running'}<span class="c-cursor">▍</span>{/if}</span>
							</div>
						{/key}
					{/if}
					{#if s.agents?.length > 0}
						{@const agWorking = s.agents.filter((a: any) => a.working).length}
						<!-- subagent tree (#18): the fan-out that used to be invisible -->
						<details class="mt-2 ml-[1.15rem]">
							<summary
								class="flex cursor-pointer select-none items-center gap-1.5 text-[0.65rem]"
								style="font-family: var(--c-mono); color: {agWorking > 0 ? '#6366f1' : 'var(--c-ink-2)'}; list-style: none;"
							>
								<span class="c-caret">▸</span>
								{#if agWorking > 0}{agWorking} agent{agWorking > 1 ? 's' : ''} working · {/if}{s.agents.length} recent
							</summary>
							<div class="mt-1.5 space-y-1.5 border-l pl-2.5" style="border-color: rgba(99,102,241,0.25);">
								{#each s.agents as a (a.id)}
									<div class="text-[0.65rem]">
										<div class="flex items-center gap-1.5">
											<span class="c-dot {a.working ? 'c-dot-run' : 'c-dot-idle'}" style="width: 0.35rem; height: 0.35rem; {a.working ? '' : 'opacity: 0.5;'}"></span>
											<span class="truncate font-semibold" style="color: {a.working ? 'var(--c-ink-0)' : 'var(--c-ink-1)'};">{a.prompt || a.id.slice(0, 8)}</span>
											<span class="ml-auto shrink-0" style="font-family: var(--c-mono); color: var(--c-ink-2);">
												{a.working ? `${Math.max(1, Math.round(a.elapsedS / 60))}m in` : `done ${a.agoS < 3600 ? `${Math.max(1, Math.floor(a.agoS / 60))}m` : `${Math.floor(a.agoS / 3600)}h`} ago`}
											</span>
										</div>
										{#if a.lastText}
											<div class="truncate pl-[0.85rem]" style="color: var(--c-ink-1);">→ {a.lastText}</div>
										{/if}
									</div>
								{/each}
							</div>
						</details>
					{/if}
					<div class="mt-2.5 flex gap-2 pl-[1.15rem]">
						<a
							href={s.rcUrl ?? 'https://claude.ai/code'}
							rel="noopener"
							onclick={(e) => jumpIn(e, s)}
							class="rounded-lg px-3 py-1.5 text-xs font-semibold no-underline"
							style="background: {s.state === 'needs-you' ? 'var(--c-accent-dim)' : 'rgba(255,255,255,0.05)'};
							       color: {s.state === 'needs-you' ? 'var(--c-accent)' : 'var(--c-ink-0)'};
							       border: 1px solid {s.state === 'needs-you' ? 'rgba(255,176,32,0.4)' : 'var(--c-glass-border)'};"
						>
							{s.state === 'needs-you' ? 'Answer in Claude ↗' : 'Open in Claude ↗'}
						</a>
						{#if s.tmuxSession && estate.termUrl}
							<!-- tmux-launched only (tier 2) — desk sessions get no fake button -->
							<a
								href="{estate.termUrl}/?arg={encodeURIComponent(s.tmuxSession)}"
								target="_blank"
								rel="noopener"
								class="rounded-lg px-3 py-1.5 text-xs no-underline"
								style="font-family: var(--c-mono); border: 1px solid var(--c-glass-border); color: var(--c-ink-1);"
							>
								⌨ open session
							</a>
						{/if}
						<a
							href="/sessions"
							class="rounded-lg px-3 py-1.5 text-xs no-underline"
							style="border: 1px solid var(--c-glass-border); color: var(--c-ink-1);"
						>
							manage
						</a>
					</div>
				</div>
				<!-- dossier back: full last exchange + process vitals; tap anywhere to flip back -->
				<div
					class="c-face c-face-back"
					role="button"
					tabindex="0"
					onclick={() => toggleFlip(s.pid)}
					onkeydown={(e) => e.key === 'Enter' && toggleFlip(s.pid)}
				>
					<div class="flex cursor-pointer items-center gap-2.5">
						<span class="text-[0.55rem] tracking-[0.25em]" style="font-family: var(--c-mono); color: var(--c-ink-2);">DOSSIER</span>
						<span class="truncate text-sm font-semibold" style="font-family: var(--c-mono);">{s.name}</span>
						<span class="ml-auto shrink-0 text-[0.6rem]" style="color: var(--c-ink-2);">flip back ↩</span>
					</div>
					{#if s.lastUserText}
						<div class="mt-2 text-xs">
							<span style="font-family: var(--c-mono); color: #6366f1;">prompt</span>
							<div style="color: var(--c-ink-1); display: -webkit-box; -webkit-line-clamp: 5; -webkit-box-orient: vertical; overflow: hidden;">{s.lastUserText}</div>
						</div>
					{/if}
					{#if s.lastText}
						<div class="mt-2 text-xs">
							<span style="font-family: var(--c-mono); color: var(--c-ink-2);">response</span>
							<div style="color: var(--c-ink-1); display: -webkit-box; -webkit-line-clamp: 5; -webkit-box-orient: vertical; overflow: hidden;">“{s.lastText}”</div>
						</div>
					{/if}
					<div class="mt-2.5 grid grid-cols-2 gap-x-3 gap-y-1 text-[0.65rem]" style="font-family: var(--c-mono); color: var(--c-ink-1);">
						<span>pid {s.pid}</span>
						<span>mem {Math.round((s.rssKb ?? 0) / 1024)} MB</span>
						<span>ctx {s.ctxPct != null ? `${s.ctxPct}%` : s.ctxTokens != null ? `${Math.round(s.ctxTokens / 1000)}k` : '—'}</span>
						<span>match {s.confidence}</span>
						{#if s.sessionId}
							<span class="col-span-2 truncate" style="color: var(--c-ink-2);" title={s.sessionId}>{s.sessionId}</span>
						{/if}
					</div>
					{#if s.sessionId}
						<!-- manual rename: writes the sidecar store, same chain-top as callsign -->
						<div class="mt-2.5 flex items-center gap-1.5">
							<input
								type="text"
								placeholder={s.name}
								value={renameDraft[s.pid] ?? ''}
								oninput={(e) => (renameDraft[s.pid] = (e.target as HTMLInputElement).value)}
								onclick={(e) => e.stopPropagation()}
								onkeydown={(e) => { e.stopPropagation(); if (e.key === 'Enter') saveRename(e, s); }}
								class="min-w-0 flex-1 rounded-lg px-2.5 py-1.5 text-xs"
								style="font-family: var(--c-mono); background: rgba(255,255,255,0.05);
								       border: 1px solid var(--c-glass-border); color: var(--c-ink-0); outline: none;"
							/>
							<button
								onclick={(e) => saveRename(e, s)}
								class="shrink-0 rounded-lg px-3 py-1.5 text-xs"
								style="font-family: var(--c-mono); border: 1px solid var(--c-glass-border);
								       color: {renameSaved === s.pid ? 'var(--c-ok)' : 'var(--c-ink-0)'}; background: rgba(255,255,255,0.04);"
							>
								{renameSaved === s.pid ? '✓' : 'rename'}
							</button>
						</div>
					{/if}
					<div class="mt-2 flex items-center gap-2">
						{#if s.sessionId}
							<button
								onclick={(e) => { e.stopPropagation(); copyResume(s); }}
								class="rounded-lg px-3 py-1.5 text-xs"
								style="font-family: var(--c-mono); border: 1px solid var(--c-glass-border); color: var(--c-ink-0); background: rgba(255,255,255,0.04);"
							>
								{copiedId === s.sessionId ? '✓ copied' : '⧉ copy resume cmd'}
							</button>
						{/if}
						<!-- two-tap kill: first tap arms for 4s, second SIGTERMs the process -->
						<button
							onclick={(e) => killSession(e, s)}
							class="ml-auto rounded-lg px-3 py-1.5 text-xs font-semibold"
							style="font-family: var(--c-mono);
							       border: 1px solid {killArmed.has(s.pid) ? 'rgba(248,113,113,0.6)' : 'var(--c-glass-border)'};
							       color: {killArmed.has(s.pid) ? '#0b0d12' : '#f87171'};
							       background: {killArmed.has(s.pid) ? '#f87171' : 'rgba(248,113,113,0.10)'};
							       {killArmed.has(s.pid) ? 'animation: c-attention 1s ease-in-out infinite;' : ''}"
						>
							{killArmed.has(s.pid) ? '⚠ tap again to kill' : '☠ kill'}
						</button>
					</div>
				</div>
				</div>
				</div>
			{/each}
				</div>
			</details>
		{/each}

		<!-- Done — transcripts with no live process (folded by default; the
		     board holds EVERYTHING without the clutter tax) -->
		{#if estate.recent?.length > 0}
			<details class="mt-2">
				<summary
					class="flex cursor-pointer select-none items-center gap-2 px-1 py-1.5 text-[0.6rem] tracking-[0.2em]"
					style="font-family: var(--c-mono); color: var(--c-ink-2); list-style: none;"
				>
					<span class="c-caret" style="color: var(--c-ink-2);">▸</span>
					DONE · RECENT
					<span style="color: rgba(139,144,160,0.5);">· {estate.recent.length} · last 48h, not running</span>
				</summary>
				<div class="mt-1 space-y-1.5">
					{#each estate.recent as r (r.sessionId)}
						<div class="c-glass px-4 py-2.5">
							<div class="flex items-center gap-2.5">
								<span class="c-dot c-dot-idle" style="opacity: 0.5;"></span>
								<div class="min-w-0">
									<div class="flex items-center gap-1.5">
										<span class="truncate text-xs font-semibold" style="font-family: var(--c-mono);">{r.name}</span>
										{#if r.runStatus}
											<!-- this Done session was a dispatch run — show its outcome -->
											<span class="shrink-0 text-[0.6rem]" style="font-family: var(--c-mono); color: {r.runStatus === 'completed' ? 'var(--c-ok)' : '#f87171'};">
												{r.runStatus === 'completed' ? '✓ run' : `✗ ${r.runStatus}`}
											</span>
										{/if}
									</div>
									<div class="truncate text-[0.6rem]" style="color: var(--c-ink-2);">
										{r.project} · ended {r.mtimeAgoS < 3600 ? `${Math.max(1, Math.floor(r.mtimeAgoS / 60))}m` : r.mtimeAgoS < 86400 ? `${Math.floor(r.mtimeAgoS / 3600)}h` : `${Math.floor(r.mtimeAgoS / 86400)}d`} ago
										{#if r.ctxTokens != null}
											· ctx {r.ctxPct != null ? `${r.ctxPct}%` : `${Math.round(r.ctxTokens / 1000)}k`}
										{/if}
									</div>
								</div>
								<span class="ml-auto flex shrink-0 items-center gap-1.5">
									{#if r.cwd}
										<!-- continue: headless resume with a new instruction (dispatch convergence) -->
										<a
											href="/dispatch?resume={r.sessionId}&cwd={encodeURIComponent(r.cwd)}"
											class="rounded-lg px-2.5 py-1 text-[0.6rem] no-underline"
											style="font-family: var(--c-mono); border: 1px solid rgba(99,102,241,0.35); color: var(--c-ink-1);"
										>
											⚡ continue
										</a>
									{/if}
									<button
										onclick={() => copyResume(r)}
										class="rounded-lg px-2.5 py-1 text-[0.6rem]"
										style="font-family: var(--c-mono); border: 1px solid var(--c-glass-border); color: {copiedId === r.sessionId ? 'var(--c-ok)' : 'var(--c-ink-1)'};"
									>
										{copiedId === r.sessionId ? '✓' : '⧉'}
									</button>
								</span>
							</div>
							{#if r.runResult}
								<div class="mt-1 truncate pl-[1.15rem] text-[0.6rem]" style="color: var(--c-ink-1);">→ {r.runResult}</div>
							{/if}
						</div>
					{/each}
				</div>
			</details>
		{/if}

		<!-- estate strip + drill-downs (runs-24h moved up into the KPI row;
		     efforts takes the slot — the tile count was already computed) -->
		<div class="mt-5 grid grid-cols-4 gap-2">
			<a href="/projects" class="c-glass px-2 py-2.5 text-center no-underline" style="color: var(--c-ink-0);">
				<div class="text-sm font-semibold" style="font-family: var(--c-mono);">{estate.tiles.efforts}</div>
				<div class="text-[0.55rem] tracking-wider" style="color: var(--c-ink-2);">EFFORTS</div>
			</a>
			<a href="/projects" class="c-glass px-2 py-2.5 text-center no-underline" style="color: var(--c-ink-0);">
				<div class="text-sm font-semibold" style="font-family: var(--c-mono);">{estate.tiles.projects}</div>
				<div class="text-[0.55rem] tracking-wider" style="color: var(--c-ink-2);">PROJECTS</div>
			</a>
			<a href="/skills" class="c-glass px-2 py-2.5 text-center no-underline" style="color: var(--c-ink-0);">
				<div class="text-sm font-semibold" style="font-family: var(--c-mono);">{estate.tiles.skills}</div>
				<div class="text-[0.55rem] tracking-wider" style="color: var(--c-ink-2);">SKILLS</div>
			</a>
			<a href="/projects" class="c-glass px-2 py-2.5 text-center no-underline" style="color: var(--c-ink-0);">
				<div class="text-sm font-semibold" style="font-family: var(--c-mono);">
					{estate.tiles.gitDirty}<span style="color: var(--c-ink-2);">✎</span>
					<span style="color: {estate.tiles.gitUnpushed > 0 ? 'var(--c-accent)' : 'var(--c-ink-0)'};">{estate.tiles.gitUnpushed}</span><span style="color: var(--c-ink-2);">↑</span>
				</div>
				<div class="text-[0.55rem] tracking-wider" style="color: var(--c-ink-2);">GIT DIRTY·UNPUSHED</div>
			</a>
		</div>

		<!-- host vitals (#20) — one quiet line; red only past hard thresholds.
		     Zabbix owns anything deeper. -->
		{#if estate.vitals}
			<div class="mt-5 text-center text-[0.6rem]" style="font-family: var(--c-mono); color: var(--c-ink-2);">
				<span style="color: {estate.vitals.load1 > estate.vitals.cores ? '#f87171' : 'inherit'};">load {estate.vitals.load1.toFixed(2)}</span>
				<span class="mx-1" style="opacity: 0.5;">·</span>
				<span style="color: {estate.vitals.ramPct > 90 ? '#f87171' : 'inherit'};">ram {estate.vitals.ramPct}%</span>
				<span class="mx-1" style="opacity: 0.5;">·</span>
				<span style="color: {estate.vitals.diskPct > 85 ? '#f87171' : 'inherit'};">disk {estate.vitals.diskPct}%</span>
			</div>
		{/if}

		<!-- terminal hatch — present and findable, deliberately NOT a bento tile -->
		{#if estate.termUrl}
			<div class="mt-5 text-center">
				<a
					href={estate.termUrl}
					target="_blank"
					rel="noopener"
					class="inline-block rounded-lg px-4 py-2 text-[0.6rem] tracking-[0.3em] no-underline"
					style="font-family: var(--c-mono); color: var(--c-ink-2); border: 1px dashed rgba(99,102,241,0.35);"
				>
					⌨ RAW SHELL · OUTSIDE THE COCKPIT
				</a>
			</div>
		{/if}
	{:else}
		<div class="mt-16 text-center text-sm" style="color: var(--c-ink-1);">
			<span class="c-dot c-dot-run mr-2 inline-block"></span>reading the estate…
		</div>
	{/if}

	<!-- JUMP-IN interstitial -->
	{#if jumping}
		<div class="c-orbs fixed inset-0 z-50 flex flex-col items-center justify-center" style="color: var(--c-ink-0);">
			<div
				class="h-24 w-24 rounded-full"
				style="border: 2px solid rgba(99,102,241,0.35); border-top-color: #6366f1; animation: c-spin 0.9s linear infinite;"
			></div>
			<div class="mt-8 text-[0.65rem] tracking-[0.35em]" style="color: var(--c-ink-2);">ENTERING</div>
			<div class="mt-2 max-w-[85vw] truncate text-xl font-semibold" style="font-family: var(--c-mono);">
				{jumping.name}
			</div>
			<div class="mt-3 text-xs" style="color: var(--c-ink-1);">
				{jumping.exact ? 'handing off to Claude — this exact session' : 'handing off to Claude — tap the session by name'}
			</div>
		</div>
	{/if}
</div>

<style>
	@keyframes c-spin {
		to {
			transform: rotate(360deg);
		}
	}
	/* tap-to-flip dossier: faces stacked in one grid cell, inner rotates */
	.c-card3d {
		perspective: 1200px;
	}
	.c-card-inner {
		display: grid;
		position: relative;
		transform-style: preserve-3d;
		transition: transform 0.55s cubic-bezier(0.35, 0.1, 0.25, 1);
	}
	.c-card-inner > :global(.c-face) {
		grid-area: 1 / 1;
		min-width: 0;
		backface-visibility: hidden;
		-webkit-backface-visibility: hidden;
	}
	/* back face is ABSOLUTE so it never drives card height — the front alone
	   sizes the card (cards had silently grown to max(front, back)); a taller
	   dossier scrolls inside the front's footprint instead */
	.c-card-inner > :global(.c-face-back) {
		position: absolute;
		inset: 0;
		overflow-y: auto;
		transform: rotateY(180deg);
	}
	.c-card-inner.c-flipped-inner {
		transform: rotateY(180deg);
	}
	/* agent constellation: moons orbiting the state dot */
	.c-orbit {
		position: absolute;
		inset: -5px;
		animation: c-spin 2.8s linear infinite;
		pointer-events: none;
	}
	.c-orbit > i {
		position: absolute;
		top: -1px;
		left: 50%;
		margin-left: -1.5px;
		width: 3px;
		height: 3px;
		border-radius: 50%;
		background: #6366f1;
		box-shadow: 0 0 4px #6366f1;
	}
	/* last-words ticker cursor */
	@keyframes c-blink {
		0%, 49% { opacity: 1; }
		50%, 100% { opacity: 0; }
	}
	:global(.c-cursor) {
		animation: c-blink 1s step-end infinite;
		color: var(--c-ok);
		margin-left: 2px;
	}
	/* group folds: hide the UA marker, rotate our caret when open */
	summary::-webkit-details-marker {
		display: none;
	}
	.c-caret {
		display: inline-block;
		transition: transform 0.15s ease;
	}
	details[open] > summary .c-caret {
		transform: rotate(90deg);
	}
</style>
