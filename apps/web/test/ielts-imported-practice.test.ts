import { describe, expect, it } from "vitest";
import { markImportedAnswers, normalizeImportedAnswer, parseImportedAnswerKey } from "../src/components/IELTSImportedPractice";

describe("IELTS imported practice answer keys", () => {
  it("parses numbered answers on separate lines", () => {
    expect(parseImportedAnswerKey("1 = B\n2: water pollution\n3 - 1974")).toEqual({
      "1": "B",
      "2": "water pollution",
      "3": "1974",
    });
  });

  it("normalizes case, punctuation and whitespace", () => {
    expect(normalizeImportedAnswer("  THE  River, Delta! ")).toBe("the river delta");
  });

  it("marks only questions included in the supplied answer key", () => {
    expect(markImportedAnswers(
      { "1": " b ", "2": "WATER pollution", "3": "wrong" },
      "1=B\n2=water pollution\n3=1974\n4=oxygen",
    )).toEqual({ correct: 2, marked: 4 });
  });

  it("returns no score when no valid answer key is supplied", () => {
    expect(markImportedAnswers({ "1": "A" }, "notes without numbered answers")).toBeNull();
  });

  it("does not award a mark for an unanswered question", () => {
    expect(markImportedAnswers({ "1": "" }, "1 = B")).toEqual({ correct: 0, marked: 1 });
  });
});
