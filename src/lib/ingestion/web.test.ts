import { describe, expect, it } from "vitest";
import { assertPublicUrl, contactPages, extractPage, isPrivateAddress, normalizeUrl, pickBusinessEmail, robotsTxtAllows, siteLooksDown } from "./web";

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

describe("business email from a website", () => {
  it("reads mailto links and text beyond the stored-text limit", () => {
    const p = extractPage(`<a href="mailto:Info%40Acme.com?subject=Hi">Mail</a><p>${"word ".repeat(3000)}</p><p>sales@acme.com</p><script>x@tracker.io</script>`, "https://acme.com/");
    expect(p.emails).toEqual(["info@acme.com", "sales@acme.com"]);
    expect(p.text).not.toContain("sales@acme.com");
  });

  it("prefers the site's own domain, accepts a personal mailbox, and ignores vendors and placeholders", () => {
    const site = "https://www.acme.com/contact";
    expect(pickBusinessEmail(["joe@gmail.com", "info@acme.com"], site)).toBe("info@acme.com");
    expect(pickBusinessEmail(["hello@mysocialpractice.com", "joe@gmail.com"], site)).toBe("joe@gmail.com");
    expect(pickBusinessEmail(["hello@mysocialpractice.com", "logo@2x.png", "noreply@acme.com"], site)).toBeNull();
    expect(pickBusinessEmail(["support@wixsite.com"], "https://acme.wixsite.com/home")).toBeNull();
  });

  it("picks same-site contact pages before about pages", () => {
    const links = ["https://acme.com/about", "https://other.com/contact", "https://acme.com/contact#form", "mailto:a@acme.com", "https://acme.com/shop"];
    expect(contactPages({ links }, "https://www.acme.com/")).toEqual(["https://acme.com/contact", "https://acme.com/about"]);
  });
});

describe("siteLooksDown", () => {
  const err = (error: string) => ({ status: "error", error });
  it.each(["HTTP 404", "HTTP 410", "HTTP 500", "getaddrinfo ENOTFOUND acme.com"])("%s means broken", (e) => expect(siteLooksDown([err(e)])).toBe(true));
  it.each(["HTTP 401", "HTTP 403", "HTTP 421", "HTTP 429", "HTTP 503", "The operation was aborted due to timeout", "fetch failed"])("%s means we couldn't check", (e) =>
    expect(siteLooksDown([err(e)])).toBe(false),
  );
  it("needs every page to fail", () => {
    expect(siteLooksDown([])).toBe(false);
    expect(siteLooksDown([err("HTTP 404"), { status: "ok" }])).toBe(false);
  });
});
