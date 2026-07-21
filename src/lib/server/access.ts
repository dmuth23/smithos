/**
 * access.ts — Cloudflare Access JWT verification (defense in depth, inc 5).
 *
 * The edge (Cloudflare Access, Google SSO) is the primary gate per AC-SEC.
 * This module makes the box verify the SAME identity assertion, so an Access
 * misconfiguration fails closed instead of silently exposing the app: any
 * request that did not pass the edge carries no valid `Cf-Access-Jwt-Assertion`
 * and is rejected here.
 *
 * Enforcement is env-gated (service environment, never the repo):
 *   CF_ACCESS_TEAM_DOMAIN  e.g. "myteam" or "myteam.cloudflareaccess.com"
 *   CF_ACCESS_AUD          the Access application's audience tag
 * Both unset → LAN-only trust mode (pre-tunnel behavior, hook passes through).
 */

declare const Buffer: any;
declare const process: any;

const teamDomainRaw: string = process?.env?.CF_ACCESS_TEAM_DOMAIN ?? '';
const audTag: string = process?.env?.CF_ACCESS_AUD ?? '';

const teamDomain = teamDomainRaw
	? teamDomainRaw.includes('.')
		? teamDomainRaw
		: `${teamDomainRaw}.cloudflareaccess.com`
	: '';

export const accessEnforced = Boolean(teamDomain && audTag);

const certsUrl = `https://${teamDomain}/cdn-cgi/access/certs`;
const issuer = `https://${teamDomain}`;

// Access signing keys rotate rarely; serve stale on fetch failure rather than
// locking the owner out because Cloudflare's certs endpoint blipped
let jwksCache: { keys: any[]; fetchedAt: number } | null = null;
const JWKS_TTL_MS = 3600_000;

async function getJwks(): Promise<any[]> {
	if (jwksCache && Date.now() - jwksCache.fetchedAt < JWKS_TTL_MS) return jwksCache.keys;
	try {
		const res = await fetch(certsUrl);
		if (!res.ok) throw new Error(`certs ${res.status}`);
		const body: any = await res.json();
		const keys = Array.isArray(body?.keys) ? body.keys : [];
		if (keys.length > 0) jwksCache = { keys, fetchedAt: Date.now() };
		return keys;
	} catch {
		return jwksCache?.keys ?? [];
	}
}

function b64urlJson(part: string): any {
	return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
}

/** True only for a signature-valid, unexpired token for OUR app from OUR team. */
export async function verifyAccessJwt(token: string): Promise<boolean> {
	try {
		const parts = token.split('.');
		if (parts.length !== 3) return false;
		const header = b64urlJson(parts[0]);
		const payload = b64urlJson(parts[1]);

		if (header?.alg !== 'RS256') return false;
		const now = Math.floor(Date.now() / 1000);
		if (typeof payload?.exp !== 'number' || payload.exp < now) return false;
		if (typeof payload?.nbf === 'number' && payload.nbf > now + 60) return false;
		if (payload?.iss !== issuer) return false;
		const aud = Array.isArray(payload?.aud) ? payload.aud : [payload?.aud];
		if (!aud.includes(audTag)) return false;

		const jwk = (await getJwks()).find((k: any) => k?.kid === header?.kid && k?.kty === 'RSA');
		if (!jwk) return false;

		const key = await crypto.subtle.importKey(
			'jwk',
			jwk,
			{ name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
			false,
			['verify']
		);
		return await crypto.subtle.verify(
			'RSASSA-PKCS1-v1_5',
			key,
			Buffer.from(parts[2], 'base64url'),
			Buffer.from(`${parts[0]}.${parts[1]}`, 'utf8')
		);
	} catch {
		return false;
	}
}

/** Private-LAN (RFC1918) client — the desk network, trusted as today. */
export function isLanAddress(addr: string): boolean {
	const a = addr.replace(/^::ffff:/, '');
	return (
		a.startsWith('192.168.') ||
		a.startsWith('10.') ||
		/^172\.(1[6-9]|2\d|3[01])\./.test(a)
	);
}
