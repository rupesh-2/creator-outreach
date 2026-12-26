import { beforeAll, describe, expect, it } from "vitest";
import { withSignature } from "@/lib/services/crm";
import { cleanDraft, sendProblem, senderBioFor } from "./clean";
import { demoMessage, localityOf, renderDemo, whatsappHref, type DemoLead } from "./demo";
import { demoToken, verifyDemoToken } from "./demo-link";
import { unsubscribeToken } from "./unsubscribe";

const lead: DemoLead = {
  display_name: "Test <Barber> & Co", handle: "1", niche: "Barber shop", address: "12 Example Rd, Acacia Ridge QLD 4110, Australia",
  phone: "+61 7 5550 0000", rating: 4.9, review_count: 1046, profile_url: "https://www.google.com/maps/x", collected_at: "2026-12-21T00:00:00Z",
};

describe("draft cleaning", () => {
  it("removes evidence codes", () => {
    expect(cleanDraft("your smoothie recipe (E13) and link [E2, E5].", "instagram")).toBe("your smoothie recipe and link.");
  });
  it("fixes the introduction for businesses only", () => {
    const t = "I’m Rupesh, a software engineer who builds simple tools for creators. I noticed";
    expect(cleanDraft(t, "google_maps")).toBe("I’m Rupesh, a software engineer. I noticed");
    expect(cleanDraft(t, "instagram")).toBe(t);
    expect(senderBioFor("Software engineer who builds products with creators.", "google_maps")).toBe("Independent software engineer.");
  });
  it("blocks what must not be sent", () => {
    expect(sendProblem("see E13 here", "instagram")).toMatch(/internal code/);
    expect(sendProblem("I build tools for creators", "google_maps")).toMatch(/creators/);
    expect(sendProblem("I build tools for creators", "instagram")).toBeNull();
    expect(sendProblem("Hi there,\n\nWalk-in only?", "google_maps")).toBeNull();
  });
  it("doesn't repeat the sender's name above the signature", () => {
    const sig = "Rupesh\r\nhttps://example.com/";
    expect(withSignature("Hi\n\nBest,\nRupesh", sig)).toBe("Hi\n\nBest,\nRupesh\nhttps://example.com/");
    expect(withSignature("Hi\n\nRupesh Bhandari", sig)).toBe("Hi\n\nRupesh\nhttps://example.com/");
    expect(withSignature("Hi\n\nThanks", sig)).toBe("Hi\n\nThanks\n\nRupesh\nhttps://example.com/");
  });
});

describe("demo site", () => {
  beforeAll(() => {
    process.env.UNSUBSCRIBE_SECRET ??= "test-secret";
  });
  it("escapes listing text, says it is a sample, and stays out of search", () => {
    const h = renderDemo(lead, { name: "Rupesh", email: "r@example.com" });
    expect(h).toContain("Test &lt;Barber&gt; &amp; Co");
    expect(h).not.toContain("<Barber>");
    expect(h).toContain("not the business's official website");
    expect(h).toContain("noindex");
    expect(h).toContain("1,046 Google reviews");
    expect(h).toContain("Your opening hours go here");
  });
  it("reads the suburb or city", () => {
    expect(localityOf(lead.address)).toBe("Acacia Ridge");
    expect(localityOf("1 Main St #2, Austin, TX 78723, United States")).toBe("Austin");
    expect(localityOf("somewhere")).toBeNull();
  });
  it("offers WhatsApp for mobiles, not Australian landlines", () => {
    expect(whatsappHref(lead.phone, "x")).toBeNull();
    expect(whatsappHref("+61 400 000 000", "a b")).toBe("https://wa.me/61400000000?text=a%20b");
  });
  it("puts the link in the message", () => expect(demoMessage(lead, "Rupesh", "https://x.co/demo/1")).toContain("https://x.co/demo/1"));
  it("accepts only its own signed links", () => {
    const id = "816404e4-e5c2-4ad4-a1aa-73231cddf192";
    expect(verifyDemoToken(demoToken(id))).toBe(id);
    expect(verifyDemoToken(demoToken(id).replace("8", "9"))).toBeNull();
    expect(verifyDemoToken(unsubscribeToken("o", id, "a@b.co"))).toBeNull();
    expect(verifyDemoToken("nope")).toBeNull();
  });
});
