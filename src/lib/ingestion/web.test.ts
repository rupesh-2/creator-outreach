import { describe, expect, it } from "vitest";
import { assertPublicUrl, extractPage, isPrivateAddress, normalizeUrl, robotsTxtAllows } from "./web";

describe("SSRF guard", () => {
  it.each(["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "0.0.0.0", "::1", "fd00::1", "::ffff:127.0.0.1"])(
    "%s is private",
    (ip) => expect(isPrivateAddress(ip)).toBe(true),
  );
  it.each(["8.8.8.8", "104.18.38.10", "2606:4700::1"])("%s is public", (ip) => expect(isPrivateAddress(ip)).toBe(false));

  it("rejects non-http, credentials, and local hosts", async () => {
    await expect(assertPublicUrl("file:///etc/passwd")).rejects.toThrow();
    await expect(assertPublicUrl("http://user:pw@example.com")).rejects.toThrow();
    await expect(assertPublicUrl("http://localhost:3000")).rejects.toThrow();
    await expect(assertPublicUrl("http://169.254.169.254/latest/meta-data")).rejects.toThrow();
  });
});

describe("page extraction", () => {
  it("keeps visible text and absolute links, drops scripts", () => {
    const html = `<html><head><title>Ink &amp; Co</title><meta name="description" content="Custom tattoos in Austin"><script>evil()</script></head>
      <body><h1>Book now</h1><p>DM to book &mdash; waitlist open</p><a href="/shop">Shop</a><a href="https://forms.gle/x">Form</a><style>.x{}</style></body></html>`;
    const p = extractPage(html, "https://ink.example.com/");
    expect(p.title).toBe("Ink & Co");
    expect(p.text).toContain("Custom tattoos in Austin");
    expect(p.text).toContain("Book now");
    expect(p.text).not.toContain("evil");
    expect(p.links).toEqual(["https://ink.example.com/shop", "https://forms.gle/x"]);
  });

  it("normalizes bare domains", () => {
    expect(normalizeUrl("stan.store/coach")).toBe("https://stan.store/coach");
    expect(normalizeUrl("  ")).toBeNull();
  });
});

describe("robots.txt", () => {
  const txt = "User-agent: Googlebot\nDisallow: /\n\nUser-agent: *\nDisallow: /private\nAllow: /private/ok\n";
  it("applies the * group with longest-match", () => {
    expect(robotsTxtAllows(txt, "/")).toBe(true);
    expect(robotsTxtAllows(txt, "/private/x")).toBe(false);
    expect(robotsTxtAllows(txt, "/private/ok/page")).toBe(true);
  });
});
