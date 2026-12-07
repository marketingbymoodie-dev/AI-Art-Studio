import { describe, expect, it } from "vitest";
import { appendDictation, speechRecognitionCtor } from "./MicButton";

describe("mic button helpers", () => {
  it("appends dictation with one space and never replaces what was typed", () => {
    expect(appendDictation("", " ten more bed jokes ")).toBe("ten more bed jokes");
    expect(appendDictation("107,", "ten more like it")).toBe("107, ten more like it");
    expect(appendDictation("keep this  ", "")).toBe("keep this  ");
  });

  it("reports no recogniser when the browser has none, so the button hides", () => {
    expect(speechRecognitionCtor({} as Window)).toBeNull();
    class Fake {}
    expect(speechRecognitionCtor({ webkitSpeechRecognition: Fake } as unknown as Window)).toBe(Fake);
  });
});
