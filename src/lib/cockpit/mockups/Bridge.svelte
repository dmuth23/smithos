<script lang="ts">
	import { MOCK, greetingFor } from './mock-data';

	let now = $state(new Date());
	let burn = $state(MOCK.burnPerHr);

	$effect(() => {
		const clock = setInterval(() => (now = new Date()), 1000);
		// fake "alive" jitter — increment 2 replaces with real burn
		const tick = setInterval(() => {
			burn = +(MOCK.burnPerHr + (Math.random() - 0.5) * 0.09).toFixed(2);
		}, 2400);
		return () => {
			clearInterval(clock);
			clearInterval(tick);
		};
	});

	const clock = $derived(
		now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
	);
</script>

<div class="min-h-full c-orbs c-grid-tex px-4 pb-24 pt-4" style="color: var(--c-ink-0);">
	<!-- greeting bar -->
	<div class="flex items-baseline justify-between">
		<div>
			<div class="text-lg font-medium">{greetingFor(now)}</div>
			<div class="text-xs" style="color: var(--c-ink-2);">THE BRIDGE · AGENTIC OS</div>
		</div>
		<div class="text-sm" style="font-family: var(--c-mono); color: var(--c-ink-1);">{clock}</div>
	</div>

	<!-- hero: estate heartbeat -->
	<div class="c-glass relative mt-4 overflow-hidden px-5 py-6 text-center">
		<div
			class="pointer-events-none absolute inset-0 m-auto h-44 w-44 rounded-full"
			style="background: radial-gradient(circle, rgba(99,102,241,0.22), transparent 70%); animation: c-hero-breathe 4s ease-in-out infinite;"
		></div>
		<div class="relative">
			<div class="text-[0.65rem] tracking-[0.25em]" style="color: var(--c-ink-2);">ESTATE BURN</div>
			<div class="mt-1 text-5xl font-semibold tabular-nums" style="font-family: var(--c-mono);">
				${burn.toFixed(2)}<span class="text-xl" style="color: var(--c-ink-1);">/hr</span>
			</div>
			<div class="mt-2 text-xs" style="color: var(--c-ink-1); font-family: var(--c-mono);">
				{MOCK.sessionsTotal} sessions · {MOCK.running} running ·
				<span style="color: var(--c-accent);">{MOCK.needsYou} needs you</span>
			</div>
		</div>
	</div>

	<!-- since-you-last-opened delta strip -->
	<div class="c-glass mt-3 flex items-center gap-2 overflow-x-auto px-4 py-2.5 text-xs whitespace-nowrap" style="font-family: var(--c-mono);">
		<span style="color: var(--c-ink-2);">SINCE {MOCK.lastOpened.toUpperCase()} →</span>
		<span>{MOCK.delta.finished} finished</span>
		<span style="color: var(--c-ink-2);">·</span>
		<span>{MOCK.delta.spent}</span>
		<span style="color: var(--c-ink-2);">·</span>
		<span style="color: var(--c-accent);">{MOCK.delta.jobsFailed} job failed</span>
		<span style="color: var(--c-ink-2);">·</span>
		<span>+{MOCK.delta.skillsAdded} skill</span>
	</div>

	<!-- bento: size = priority -->
	<div class="mt-3 grid grid-cols-2 gap-3">
		<div class="c-glass col-span-2 px-4 py-3">
			<div class="flex items-center justify-between">
				<div class="text-[0.65rem] tracking-[0.2em]" style="color: var(--c-ink-2);">SESSIONS</div>
				<span class="c-dot c-dot-need"></span>
			</div>
			<div class="mt-1 text-2xl font-semibold" style="font-family: var(--c-mono);">{MOCK.sessionsTotal}</div>
			<div class="text-xs" style="color: var(--c-ink-1);">{MOCK.running} running · {MOCK.needsYou} waiting on you</div>
		</div>
		<div class="c-glass px-4 py-3">
			<div class="text-[0.65rem] tracking-[0.2em]" style="color: var(--c-ink-2);">SPEND TODAY</div>
			<div class="mt-1 text-xl font-semibold" style="font-family: var(--c-mono);">{MOCK.tiles.spendToday}</div>
		</div>
		<div class="c-glass px-4 py-3">
			<div class="text-[0.65rem] tracking-[0.2em]" style="color: var(--c-ink-2);">JOBS</div>
			<div class="mt-1 text-xl font-semibold" style="font-family: var(--c-mono);">
				{MOCK.tiles.jobsOk}<span style="color: var(--c-ok);">✓</span>
				<span class="text-sm" style="color: var(--c-accent);">{MOCK.tiles.jobsFailed}✗</span>
			</div>
		</div>
		<div class="c-glass px-4 py-3">
			<div class="text-[0.65rem] tracking-[0.2em]" style="color: var(--c-ink-2);">LIBRARY</div>
			<div class="mt-1 text-xl font-semibold" style="font-family: var(--c-mono);">{MOCK.tiles.skills}</div>
			<div class="text-xs" style="color: var(--c-ink-1);">skills</div>
		</div>
		<div class="c-glass px-4 py-3">
			<div class="text-[0.65rem] tracking-[0.2em]" style="color: var(--c-ink-2);">EFFORTS</div>
			<div class="mt-1 text-xl font-semibold" style="font-family: var(--c-mono);">{MOCK.tiles.efforts}</div>
			<div class="text-xs" style="color: var(--c-ink-1);">in flight · {MOCK.tiles.projects} projects</div>
		</div>
	</div>

	<!-- who needs me — session list, urgency-ordered -->
	<div class="mt-5 text-[0.65rem] tracking-[0.25em]" style="color: var(--c-ink-2);">WHO NEEDS ME</div>
	<div class="mt-2 space-y-2.5">
		{#each MOCK.sessions as s}
			<div class="c-glass px-4 py-3 {s.state === 'needs-you' ? 'c-need-card' : ''}">
				<div class="flex items-center gap-2.5">
					<span class="c-dot {s.state === 'needs-you' ? 'c-dot-need' : s.state === 'running' ? 'c-dot-run' : 'c-dot-idle'}"></span>
					<span class="text-sm font-medium" style="font-family: var(--c-mono);">{s.name}</span>
					<span class="ml-auto text-xs" style="color: var(--c-ink-2); font-family: var(--c-mono);">{s.age}</span>
				</div>
				<div class="mt-1 flex items-center gap-2 pl-[1.15rem]">
					<span class="text-xs" style="color: var(--c-ink-1);">{s.project} — {s.why}</span>
				</div>
				{#if s.state === 'needs-you'}
					<button
						class="mt-2.5 ml-[1.15rem] rounded-lg px-3 py-1.5 text-xs font-semibold"
						style="background: var(--c-accent-dim); color: var(--c-accent); border: 1px solid rgba(255,176,32,0.4);"
					>
						Open in Claude ↗
					</button>
				{/if}
			</div>
		{/each}
	</div>
</div>
