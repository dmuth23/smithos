import type { Handle } from '@sveltejs/kit';
import { accessEnforced, verifyAccessJwt, isLanAddress } from '$lib/server/access';

/**
 * AUTH SEAM — every request flows through here.
 *
 * Pre-tunnel (CF_ACCESS_* unset): LAN-only trust mode, pass-through.
 *
 * Tunnel mode (CF_ACCESS_TEAM_DOMAIN + CF_ACCESS_AUD set): tunnel traffic
 * arrives from loopback (cloudflared runs on this box) and MUST carry a
 * signature-valid Cloudflare Access JWT — so even if the edge policy is
 * misconfigured, unauthenticated traffic dies here (AC-SEC defense in depth).
 * Desk clients on the private LAN stay trusted, same as today.
 */
export const handle: Handle = async ({ event, resolve }) => {
	if (accessEnforced) {
		let addr = '';
		try {
			addr = event.getClientAddress();
		} catch {
			// no socket address (prerender etc.) — treat as untrusted
		}
		if (!isLanAddress(addr)) {
			const token = event.request.headers.get('cf-access-jwt-assertion');
			if (!token || !(await verifyAccessJwt(token))) {
				console.warn(`[access] DENY ${addr || '?'} ${event.url.pathname} (no valid Access JWT)`);
				return new Response('forbidden', { status: 403 });
			}
		}
	}
	return resolve(event);
};
