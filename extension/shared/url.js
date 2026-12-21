const SENSITIVE_PARAMS = [
  "token", "access_token", "refresh_token", "id_token", "session", "sessionid",
  "auth", "password", "passwd", "otp", "code", "api_key", "apikey", "secret",
  "signature", "sig",
  "x-amz-signature", "x-amz-security-token", "x-goog-signature",
];
const TRACKING_PARAMS = new Set([
  "fbclid", "gclid", "dclid", "msclkid", "mc_eid", "igshid", "_ga",
]);

// A final dot marks an absolute DNS name. Compare it like the same name
// without the dot, but leave the URL itself intact for archiving.
export function hostKey(host) {
  return host.toLowerCase().replace(/\.$/, "");
}

export function isPrivateHost(host) {
  host = hostKey(host);
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return true;
  if (host === "::1" || host.startsWith("[")) return true;
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!ipv4) return false;
  const octets = ipv4.slice(1).map(Number);
  if (octets.some((n) => n > 255)) return false;
  const [a, b] = octets;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

export function hostExcluded(host, list) {
  host = hostKey(host);
  return list.some((raw) => {
    const p = hostKey(raw.trim());
    if (!p) return false;
    if (p.startsWith("*.")) return host === p.slice(2) || host.endsWith(p.slice(1));
    return host === p || host.endsWith("." + p);
  });
}

export function normalise(rawUrl, settings) {
  let u;
  try { u = new URL(rawUrl); } catch { return null; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  u.hash = "";
  if (u.username || u.password) return null; // never send credential-embedded URLs
  if (settings.stripTracking) {
    for (const k of [...u.searchParams.keys()]) {
      if (k.toLowerCase().startsWith("utm_") || TRACKING_PARAMS.has(k.toLowerCase())) {
        u.searchParams.delete(k);
      }
    }
  }
  return u;
}

export function shouldSkip(u, settings) {
  const host = u.hostname;
  if (isPrivateHost(host)) return "private-host";
  if (hostExcluded(host, settings.excludeHosts)) return "excluded-host";
  if (settings.excludePatterns.some((p) => p && u.href.includes(p))) return "excluded-pattern";
  if (settings.skipSensitiveQuery) {
    for (const k of u.searchParams.keys()) {
      if (SENSITIVE_PARAMS.includes(k.toLowerCase())) return "sensitive-query";
    }
  }
  return null;
}

