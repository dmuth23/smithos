<script lang="ts">
	import '$lib/cockpit/tokens.css';

	// /usage — the cap-capacity drill-down (steal list #13 reframed + #14).
	// Subscription framing: no dollars anywhere; the scarce resource is the
	// window, so everything is shares and shapes.

	let report: any = $state(null);
	let limits: any = $state(null);
	let now = $state(new Date());

	$effect(() => {
		const clock = setInterval(() => (now = new Date()), 1000);
		loadAll();
		const poll = setInterval(loadAll, 120000);
		return () => {
			clearInterval(clock);
			clearInterval(poll);
		};
	});

	async function loadAll() {
		try {
			const [r, l] = await Promise.all([fetch('/api/usage'), fetch('/api/limits')]);
			if (r.ok) report = await r.json();
			if (l.ok) limits = await l.json();
		} catch {
			// keep last snapshot
		}
	}

	function fmtTok(n: number): string {
		if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1)}B`;
		if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
		if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
		return `${n}`;
	}
	function totalTok(t: any): number {
		return (t?.inTok ?? 0) + (t?.outTok ?? 0) + (t?.crTok ?? 0) + (t?.cwTok ?? 0);
	}

	// burn-shape segments — fixed identity order + fixed colors (never cycled);
	// amber stays reserved for needs-you, so it appears nowhere here
	const SEGMENTS = [
		{ key: 'crTok', label: 'cache read', color: 'var(--c-ok)' },
		{ key: 'cwTok', label: 'cache write', color: '#6366f1' },
		{ key: 'inTok', label: 'uncached in', color: '#8b90a0' },
		{ key: 'outTok', label: 'output', color: '#f87171' }
	];
	function segPct(shape: any, key: string): number {
		const total = totalTok(shape);
		return total > 0 ? ((shape[key] ?? 0) / total) * 100 : 0;
	}

	function windowMeta(key: string): { title: string; resetIn: string | null; pctLeft: number | null } {
		const title = key === '5h' ? '5H BLOCK' : 'WEEK';
		if (!limits?.available) return { title, resetIn: null, pctLeft: null };
		const w = (limits.windows as any[]).find((x) =>
			key === '5h' ? x.kind === 'session' : x.kind === 'weekly_all'
		);
		if (!w) return { title, resetIn: null, pctLeft: null };
		const s = Math.max(0, Math.floor((Date.parse(w.resetsAt) - now.getTime()) / 1000));
		const d = Math.floor(s / 86400);
		const h = Math.floor((s % 86400) / 3600);
		const m = Math.floor((s % 3600) / 60);
		return {
			title,
			resetIn: d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m`,
			pctLeft: Math.max(0, 100 - w.percent)
		};
	}
</script>

<svelte:head>
	<title>Usage · Agentic OS</title>
	<meta name="theme-color" content="#0a0b0e" />
</svelte:head>

<div class="min-h-dvh c-orbs c-grid-tex px-4 pb-16 pt-4" style="color: var(--c-ink-0);">
	<div class="flex items-baseline justify-between">
		<div>
			<a href="/" class="text-xs no-underline" style="font-family: var(--c-mono); color: var(--c-ink-2);">← cockpit</a>
			<div class="mt-1 text-lg font-medium">Window usage</div>
			<div class="text-[0.6rem] tracking-[0.25em]" style="color: var(--c-ink-2);">WHAT ATE THE CAP</div>
		</div>
	</div>

	{#if report}
		{#each report.windows as w (w.key)}
			{@const meta = windowMeta(w.key)}
			<div class="c-glass mt-4 px-4 py-3.5">
				<div class="flex items-baseline gap-2">
					<span class="text-[0.65rem] tracking-[0.25em]" style="font-family: var(--c-mono); color: var(--c-ink-2);">{meta.title}</span>
					{#if meta.pctLeft != null}
						<span class="text-[0.65rem]" style="font-family: var(--c-mono); color: {meta.pctLeft <= 20 ? '#f87171' : meta.pctLeft <= 50 ? '#fbbf24' : 'var(--c-ok)'};">
							{meta.pctLeft}% left
						</span>
					{/if}
					{#if meta.resetIn}
						<span class="ml-auto text-[0.65rem]" style="font-family: var(--c-mono); color: var(--c-ink-2);">resets {meta.resetIn}</span>
					{/if}
				</div>

				<!-- burn shape (#14): where the tokens went, structurally -->
				{#if totalTok(w.shape) > 0}
					<div class="mt-3 flex h-3 w-full gap-[2px] overflow-hidden rounded">
						{#each SEGMENTS as seg (seg.key)}
							{#if segPct(w.shape, seg.key) > 0.5}
								<div style="width: {segPct(w.shape, seg.key)}%; background: {seg.color}; border-radius: 2px;"></div>
							{/if}
						{/each}
					</div>
					<div class="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[0.6rem]" style="font-family: var(--c-mono); color: var(--c-ink-1);">
						{#each SEGMENTS as seg (seg.key)}
							<span class="flex items-center gap-1">
								<span class="inline-block h-2 w-2 rounded-[2px]" style="background: {seg.color};"></span>
								{seg.label} {Math.round(segPct(w.shape, seg.key))}% · {fmtTok(w.shape[seg.key])}
							</span>
						{/each}
					</div>

					<!-- cap-share by project (#13) -->
					<div class="mt-4 space-y-2">
						{#each w.perProject.slice(0, 10) as p (p.project)}
							<div>
								<div class="flex items-baseline gap-2 text-xs">
									<span class="truncate" style="font-family: var(--c-mono);">{p.project}</span>
									<span class="ml-auto shrink-0 tabular-nums font-semibold" style="font-family: var(--c-mono);">{p.sharePct}%</span>
									<span class="shrink-0 text-[0.6rem] tabular-nums" style="font-family: var(--c-mono); color: var(--c-ink-2);">{fmtTok(totalTok(p.tokens))} tok</span>
								</div>
								<div class="mt-1 h-1 overflow-hidden rounded-full" style="background: rgba(255,255,255,0.06);">
									<div class="h-full rounded-full" style="width: {p.sharePct}%; background: #6366f1;"></div>
								</div>
							</div>
						{/each}
						{#if w.perProject.length > 10}
							<div class="text-[0.6rem]" style="font-family: var(--c-mono); color: var(--c-ink-2);">
								+{w.perProject.length - 10} smaller projects folded
							</div>
						{/if}
					</div>
				{:else}
					<div class="mt-3 text-xs" style="color: var(--c-ink-1);">no observed usage in this window</div>
				{/if}
			</div>
		{/each}

		<div class="mt-3 px-1 text-[0.55rem]" style="font-family: var(--c-mono); color: var(--c-ink-2);">
			{report.weightingNote}
		</div>
	{:else}
		<div class="mt-16 text-center text-sm" style="color: var(--c-ink-1);">
			<span class="c-dot c-dot-run mr-2 inline-block"></span>reading transcripts…
		</div>
	{/if}
</div>
