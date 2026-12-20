import { describe, expect, it } from "vitest";
import { addressOf, isPublicUrl } from "./crm";

describe("unsubscribe link target", () => {
  it("treats local dev URLs as not public", () => {
    for (const u of ["http://localhost:3000", "http://127.0.0.1:3000/", "http://[::1]:3000", "https://localhost"]) expect(isPublicUrl(u)).toBe(false);
  });
  it("treats deployed URLs as public", () => {
    for (const u of ["https://creator-outreach.vercel.app", "https://outreach.bhandarirupesh.com.np", "https://localhost-tools.example.com"])
      expect(isPublicUrl(u)).toBe(true);
  });
  it("extracts the address from a From header", () => {
    expect(addressOf("Rupesh <rupesh@bhandarirupesh.com.np>")).toBe("rupesh@bhandarirupesh.com.np");
    expect(addressOf(" rupesh@bhandarirupesh.com.np ")).toBe("rupesh@bhandarirupesh.com.np");
  });
});

import { withSignature } from "./crm";

describe("email signature", () => {
  const sig = "Rupesh\nhttps://bhandarirupesh.com.np/";
  it("appends the signature after a blank line", () => {
    expect(withSignature("Hi Mia,\n\nLoved your reel.\n", sig)).toBe(`Hi Mia,\n\nLoved your reel.\n\n${sig}`);
  });
  it("skips empty signatures and doesn't duplicate one already in the body", () => {
    expect(withSignature("Hi", "  ")).toBe("Hi");
    expect(withSignature(`Hi\n\n${sig}`, sig)).toBe(`Hi\n\n${sig}`);
  });
});

import { mailtoHref, manualEmailText } from "./crm";

describe("manual email", () => {
  it("adds the signature and a reply-to-unsubscribe line", () => {
    const t = manualEmailText("Hi Mia,\n\nQuick question.", "Rupesh");
    expect(t.startsWith("Hi Mia,\n\nQuick question.\n\nRupesh\n\n—\n")).toBe(true);
    expect(t).toMatch(/reply "unsubscribe"/);
  });
  it("builds a mailto link with encoded subject and CRLF body", () => {
    const href = mailtoHref("mia@studio.com", "Bookings & clients", "Hi Mia,\nThanks");
    expect(href).toBe("mailto:mia@studio.com?subject=Bookings%20%26%20clients&body=Hi%20Mia%2C%0D%0AThanks");
  });
  it("omits an empty subject", () => {
    expect(mailtoHref("a@b.co", null, "x")).toBe("mailto:a@b.co?body=x");
  });
});
