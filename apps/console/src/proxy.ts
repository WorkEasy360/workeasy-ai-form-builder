import { NextResponse, type NextRequest } from "next/server";

/**
 * Former console hostnames (CONSOLE_LEGACY_HOSTS, comma separated) redirect
 * to the same path on CONSOLE_PUBLIC_URL, so bookmarks and invitation links
 * sent before the move keep working. The API accepts the console's own
 * origin only, so the console cannot be used on an old name directly.
 * /healthz still answers on every hostname: the platform health-checks each
 * routed hostname without following redirects. Nothing happens unless both
 * settings are present.
 */
export function proxy(request: NextRequest) {
  const legacy = (process.env.CONSOLE_LEGACY_HOSTS ?? "")
    .split(",")
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean);
  const target = process.env.CONSOLE_PUBLIC_URL;
  const host = (request.headers.get("host") ?? "").toLowerCase();
  if (!target || !legacy.includes(host) || request.nextUrl.pathname === "/healthz") return NextResponse.next();
  const url = new URL(`${request.nextUrl.pathname}${request.nextUrl.search}`, target);
  return NextResponse.redirect(url, 308);
}
