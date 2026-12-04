import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { proxy } from "./proxy";

function request(host: string, path: string): NextRequest {
  return new NextRequest(`http://${host}${path}`, { headers: { host } });
}

describe("console redirect from former hostnames", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("sends a former hostname to the same path and query on the console's address", () => {
    vi.stubEnv("CONSOLE_PUBLIC_URL", "https://forms.example.com");
    vi.stubEnv("CONSOLE_LEGACY_HOSTS", "forms-admin.example.com, old.example.com");
    const res = proxy(request("forms-admin.example.com", "/invite/abc?x=1"));
    expect(res.status).toBe(308);
    expect(res.headers.get("location")).toBe("https://forms.example.com/invite/abc?x=1");
    expect(proxy(request("OLD.example.com", "/")).headers.get("location")).toBe("https://forms.example.com/");
  });

  it("keeps /healthz answering on every hostname and leaves the console's own hostname alone", () => {
    vi.stubEnv("CONSOLE_PUBLIC_URL", "https://forms.example.com");
    vi.stubEnv("CONSOLE_LEGACY_HOSTS", "forms-admin.example.com");
    expect(proxy(request("forms-admin.example.com", "/healthz")).headers.get("location")).toBeNull();
    expect(proxy(request("forms.example.com", "/o/x/forms")).headers.get("location")).toBeNull();
  });

  it("does nothing unless both settings are present", () => {
    vi.stubEnv("CONSOLE_LEGACY_HOSTS", "forms-admin.example.com");
    vi.stubEnv("CONSOLE_PUBLIC_URL", "");
    expect(proxy(request("forms-admin.example.com", "/")).headers.get("location")).toBeNull();
  });
});
