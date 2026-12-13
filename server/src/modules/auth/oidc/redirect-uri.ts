export interface RedirectUriPolicy {
  appUrl: string;
  nativeRedirectUri: string;
}

function normalizeWebRedirectUri(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    if (url.username || url.password) return null;
    return url.origin + url.pathname;
  } catch {
    return null;
  }
}

export function isAllowedRedirectUri(candidate: string, policy: RedirectUriPolicy): boolean {
  // Private-use schemes share a null URL origin, so compare the full callback string.
  if (candidate === policy.nativeRedirectUri) return true;

  const webCandidate = normalizeWebRedirectUri(candidate);
  const webRedirectUri = `${policy.appUrl.replace(/\/$/, '')}/oauth2-callback`;
  return webCandidate !== null && webCandidate === normalizeWebRedirectUri(webRedirectUri);
}
