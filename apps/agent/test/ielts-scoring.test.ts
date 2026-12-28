import { describe, expect, it } from "vitest";
import { isIeltsAnswerCorrect, normalizeAnswer } from "../src/api/routes/ielts";

describe("IELTS objective answer marking", () => {
  it("normalizes case, punctuation and repeated whitespace", () => {
    expect(normalizeAnswer("  THE  River,  Delta! ")).toBe("the river delta");
  });

  it("accepts equivalent capitalization and punctuation", () => {
    expect(isIeltsAnswerCorrect("12 OCTOBER.", "12 October")).toBe(true);
  });

  it("accepts explicitly configured answer variants", () => {
    expect(isIeltsAnswerCorrect("Oct 12", "12 October", ["Oct 12"])).toBe(true);
  });

  it("does not accept an answer that is merely related", () => {
    expect(isIeltsAnswerCorrect("12th October", "12 October")).toBe(false);
  });

  it("does not treat an empty response as correct", () => {
    expect(isIeltsAnswerCorrect("", "the northern entrance")).toBe(false);
  });
});
