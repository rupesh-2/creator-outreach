import { describe, expect, it } from "vitest";
import { urlsInText } from "./opportunity";

describe("urlsInText", () => {
  it("finds web addresses in a bio and skips non-URLs, emails and social links", () => {
    expect(urlsInText("Coach 💪 stan.store/coachjess | book: www.inkstudio.com.au/book | email jess@coach.com | Mr.Smith | instagram.com/x")).toEqual([
      "https://stan.store/coachjess",
      "https://www.inkstudio.com.au/book",
    ]);
    expect(urlsInText(null)).toEqual([]);
  });
});
