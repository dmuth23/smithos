<script lang="ts">
	import '$lib/cockpit/tokens.css';
	import Bridge from '$lib/cockpit/mockups/Bridge.svelte';
	import LaunchDeck from '$lib/cockpit/mockups/LaunchDeck.svelte';
	import SituationBoard from '$lib/cockpit/mockups/SituationBoard.svelte';

	const concepts = [
		{ label: '1 · THE BRIDGE' },
		{ label: '2 · LAUNCH DECK' },
		{ label: '3 · SITUATION BOARD' }
	];

	let active = $state(0);
	let scroller: HTMLDivElement;

	function onScroll() {
		active = Math.round(scroller.scrollLeft / scroller.clientWidth);
	}
	function jump(i: number) {
		scroller.scrollTo({ left: i * scroller.clientWidth, behavior: 'smooth' });
	}
</script>

<svelte:head>
	<title>Landing mockups · agentic-os</title>
	<meta name="theme-color" content="#0a0b0e" />
</svelte:head>

<div class="fixed inset-0 flex flex-col" style="background: var(--c-bg-0);">
	<!-- mockup banner -->
	<div
		class="flex items-center justify-between px-4 py-2 text-[0.6rem] tracking-[0.2em]"
		style="background: #16121e; color: var(--c-ink-1); font-family: var(--c-mono);"
	>
		<span>INCREMENT 1 · 3-WAY MOCKUP · FAKE DATA</span>
		<span>swipe ⇄</span>
	</div>

	<!-- horizontally snapping concept panes -->
	<div
		bind:this={scroller}
		onscroll={onScroll}
		class="flex flex-1 snap-x snap-mandatory overflow-x-auto overflow-y-hidden"
		style="scrollbar-width: none;"
	>
		<section class="h-full w-full shrink-0 snap-start overflow-y-auto"><Bridge /></section>
		<section class="h-full w-full shrink-0 snap-start overflow-y-auto"><LaunchDeck /></section>
		<section class="h-full w-full shrink-0 snap-start overflow-y-auto"><SituationBoard /></section>
	</div>

	<!-- concept switcher -->
	<div
		class="pointer-events-none absolute inset-x-0 bottom-0 flex justify-center pb-5"
		style="padding-bottom: max(1.25rem, env(safe-area-inset-bottom));"
	>
		<div
			class="pointer-events-auto flex items-center gap-1 rounded-full px-2 py-1.5"
			style="background: rgba(16,19,26,0.9); border: 1px solid var(--c-glass-border); backdrop-filter: blur(12px);"
		>
			{#each concepts as c, i}
				<button
					onclick={() => jump(i)}
					class="rounded-full px-3 py-1.5 text-[0.6rem] tracking-wider"
					style="font-family: var(--c-mono);
					       color: {active === i ? 'var(--c-bg-0)' : 'var(--c-ink-1)'};
					       background: {active === i ? 'var(--c-ink-0)' : 'transparent'};"
				>
					{c.label}
				</button>
			{/each}
		</div>
	</div>
</div>
