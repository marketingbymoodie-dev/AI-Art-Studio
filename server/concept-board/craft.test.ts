import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { checkLettering, letterNoteFor } from "./craft";

const png = await sharp({ create: { width: 8, height: 8, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 0 } } }).png().toBuffer();

describe("craft check", () => {
  const saved = process.env.ANTHROPIC_API_KEY;
  beforeEach(() => { process.env.ANTHROPIC_API_KEY = "sk-ant-test"; });
  afterEach(() => { process.env.ANTHROPIC_API_KEY = saved; });

  it("the operator's spelling is the truth: the US respelling fails and the redo note spells it out", async () => {
    const run = vi.fn(async () => [{ mainText: "UNRAVELING", otherText: [], otherTextMisspelled: [] }]);
    const result = await checkLettering(png, { exactWords: "Unravelling", garment: "dark" }, run as never);
    expect(result.craft).toMatchObject({ status: "fail", missing: ["unravelling"], extra: ["unraveling"], readText: "UNRAVELING" });
    // Vision call got a flattened JPEG, never the raw transparent PNG.
    const content = run.mock.calls[0][1] as Array<{ type: string; source?: { media_type: string } }>;
    expect(content[0].source?.media_type).toBe("image/jpeg");
    expect(letterNoteFor("Unravelling", result.craft)).toBe('Text reads exactly: "Unravelling". Spell every word exactly as given: UNRAVELLING = U-N-R-A-V-E-L-L-I-N-G.');
  });

  it("passes an exact read; extra in-drawing words are fine when spelled right and fail when garbled", async () => {
    const ok = vi.fn(async () => [{ mainText: "Not Today", otherText: ["TRIAL MIX"], otherTextMisspelled: [] }]);
    expect((await checkLettering(png, { exactWords: "Not today", garment: "light" }, ok as never)).craft.status).toBe("pass");
    const garbled = vi.fn(async () => [{ mainText: "", otherText: ["TRAIL MXI"], otherTextMisspelled: ["TRAIL MXI"] }]);
    const result = await checkLettering(png, { exactWords: "", garment: "light" }, garbled as never);
    expect(result.craft).toMatchObject({ status: "fail", misspelled: ["TRAIL MXI"] });
    expect(letterNoteFor("", result.craft)).toContain("TRAIL MXI");
  });

  it("skips without a key instead of blocking the board", async () => {
    process.env.ANTHROPIC_API_KEY = "";
    const run = vi.fn();
    expect((await checkLettering(png, { exactWords: "Hi", garment: "dark" }, run as never)).craft.status).toBe("skipped");
    expect(run).not.toHaveBeenCalled();
  });
});
