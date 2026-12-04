// In-memory signed guest session ticket cache (never written to localStorage/sessionStorage).
let cachedTicket: { token: string; expiresAtMs: number } | null = null;
let inflightPromise: Promise<string> | null = null;

export async function getGuestSessionTicket(forceRefresh = false): Promise<string> {
  const now = Date.now();
  if (!forceRefresh && cachedTicket && cachedTicket.expiresAtMs > now + 60_000) {
    return cachedTicket.token;
  }

  if (forceRefresh) {
    cachedTicket = null;
  }

  if (inflightPromise) {
    return inflightPromise;
  }

  inflightPromise = (async () => {
    const res = await fetch('/api/session/guest', { method: 'POST' });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body?.token) {
      throw new Error(
        body?.error || 'Unable to start guest demo session. Please sign in with Google or try again shortly.'
      );
    }
    const expiresInSec = Number(body.expiresInSeconds || 3600);
    cachedTicket = {
      token: String(body.token),
      expiresAtMs: Date.now() + expiresInSec * 1000,
    };
    return cachedTicket.token;
  })();

  try {
    return await inflightPromise;
  } finally {
    inflightPromise = null;
  }
}

export function clearGuestSessionTicket() {
  cachedTicket = null;
}
