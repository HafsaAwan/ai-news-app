import { isIP } from "node:net";
import ipaddr from "ipaddr.js";

const tracking = new Set([
  "fbclid", "gclid", "dclid", "gbraid", "wbraid", "msclkid", "igshid",
  "mc_cid", "mc_eid", "_hsenc", "_hsmi", "mkt_tok",
]);

export function hostname(url: URL) {
  return url.hostname.replace(/^\[|\]$|\.$/g, "");
}

export function isPublicAddress(address: string) {
  if (!isIP(address) || address.includes("%")) return false;
  const parsed = ipaddr.parse(address);
  // Only ordinary public unicast is allowed. Mapped and transition IPv6 are excluded.
  if (parsed instanceof ipaddr.IPv4) return parsed.range() === "unicast";
  return parsed.range() === "unicast"
    && parsed.match(ipaddr.IPv6.parse("2000::"), 3)
    && !parsed.match(ipaddr.IPv6.parse("2001::"), 23)
    && !parsed.match(ipaddr.IPv6.parse("3fff::"), 20);
}

export function publicHttpUrl(input: string, base?: URL) {
  const url = new URL(input, base);
  const host = hostname(url);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password
    || url.port || !host || (isIP(host)
      ? !isPublicAddress(host)
      : !host.includes(".") || /(?:^|\.)(?:localhost|local|internal|home|lan)$/.test(host))) {
    throw new Error("Unsafe URL");
  }
  return url;
}

export function cleanArticleUrl(input: string, base: URL) {
  const link = input.trim();
  if (!link || link.length > 4096 || /\s/u.test(link)) return null;
  try {
    const url = publicHttpUrl(link, base);
    url.hash = "";
    // Keep the raw encoding and order of remaining parameters, including signed values.
    const query = url.search.slice(1);
    const parts = query.split("&");
    const kept = parts.filter((part) => {
      const key = new URLSearchParams(part).keys().next().value?.toLowerCase();
      return key === undefined || (!key.startsWith("utm_") && !tracking.has(key));
    });
    if (kept.length !== parts.length) url.search = kept.join("&");
    return { url: url.href, canonicalUrl: url.href };
  } catch {
    return null;
  }
}
