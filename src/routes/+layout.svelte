<script lang="ts">
	import '../app.css';
	import '$lib/cockpit/tokens.css';
	import { page } from '$app/state';

	let { children } = $props();

	// the cockpit landing + mockups are phone-first, full-viewport — no chrome
	const bare = $derived(page.url.pathname === '/' || page.url.pathname.startsWith('/mockups'));

	const navItems = [
		{ href: '/sessions', label: 'Sessions', icon: '⌬' },
		{ href: '/projects', label: 'Projects', icon: '◈' },
		{ href: '/skills', label: 'Skills', icon: '⬡' },
		{ href: '/dispatch', label: 'Dispatch', icon: '⚡' }
	];

	const title = $derived(
		navItems.find((n) => page.url.pathname.startsWith(n.href))?.label ?? 'Agentic OS'
	);
</script>

{#if bare}
	{@render children()}
{:else}
	<!-- drill-down shell: cockpit sub-page chrome (mobile-first top bar) -->
	<div class="flex min-h-dvh flex-col" style="background: var(--c-bg-0); color: var(--c-ink-0);">
		<header
			class="sticky top-0 z-30 border-b"
			style="background: rgba(10,11,14,0.92); border-color: var(--c-glass-border); backdrop-filter: blur(14px);"
		>
			<div class="flex items-center gap-3 px-4 py-3">
				<a href="/" class="flex items-center gap-1.5 text-sm no-underline" style="color: var(--c-ink-1);">
					<span style="color: #6366f1;">◂</span> Cockpit
				</a>
				<span class="text-sm font-semibold" style="font-family: var(--c-mono);">{title}</span>
				<span class="ml-auto text-[0.6rem] tracking-[0.2em]" style="color: var(--c-ink-2);">AGENTIC OS</span>
			</div>
			<nav class="flex gap-1.5 overflow-x-auto px-3 pb-2.5" style="scrollbar-width: none;">
				{#each navItems as item}
					{@const active = page.url.pathname.startsWith(item.href)}
					<a
						href={item.href}
						class="flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs no-underline"
						style="font-family: var(--c-mono);
						       color: {active ? 'var(--c-bg-0)' : 'var(--c-ink-1)'};
						       background: {active ? 'var(--c-ink-0)' : 'var(--c-glass)'};
						       border: 1px solid {active ? 'transparent' : 'var(--c-glass-border)'};"
					>
						<span style="color: {active ? 'var(--c-bg-0)' : '#6366f1'};">{item.icon}</span>
						{item.label}
					</a>
				{/each}
			</nav>
		</header>

		<main class="flex-1">
			{@render children()}
		</main>
	</div>
{/if}
