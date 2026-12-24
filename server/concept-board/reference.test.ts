import { describe, expect, it, vi } from "vitest";
import { extractStyleTraits, parseReferenceUrl, sanitizeStyleTraits, styleTraitsText } from "./reference";
import { buildProposeUser, filterProposals, type TasteEvidence } from "./taste";

describe("reference URL → style traits only", () => {
  it("keeps the five style keys and drops sentences that name content", () => {
    const traits = sanitizeStyleTraits({
      palette: "Muted mustard and teal, low saturation. A dog wearing a crown sits centre.",
      lineWeight: "Thick uneven ink outline; hand-drawn.",
      layout: "Centred badge with generous negative space. The text says BEST BOY.",
      texture: "Halftone grain over flat fills.",
      finish: "Distressed screen-print.",
      subject: "golden retriever",
    } as never);
    expect(traits.palette).toBe("Muted mustard and teal, low saturation.");
    expect(traits.layout).toBe("Centred badge with generous negative space.");
    expect(Object.keys(traits)).toEqual(["palette", "lineWeight", "layout", "texture", "finish"]);
    expect(styleTraitsText(traits)).not.toMatch(/dog|BEST BOY|retriever/);
  });

  it("the vision call receives the image, but what comes out is text with no image data", async () => {
    const image = Buffer.from("fake-jpeg-bytes-".repeat(64));
    const run = vi.fn(async () => [{ palette: "Warm cream and rust", lineWeight: "Clean vector", layout: "Stacked", texture: "Flat", finish: "Crisp" }]);
    const result = await extractStyleTraits(image, run as never);
    expect(run).toHaveBeenCalledTimes(1);
    const serialised = JSON.stringify(result);
    expect(serialised).not.toContain(image.toString("base64").slice(0, 32));
    expect(result.text).toBe("Palette: Warm cream and rust\nLine weight: Clean vector\nLayout: Stacked\nTexture: Flat\nFinish: Crisp");
    expect(Buffer.isBuffer((result as { image?: unknown }).image)).toBe(false);
  });

  it("only accepts public https image addresses", () => {
    expect(parseReferenceUrl("")).toBeNull();
    expect(parseReferenceUrl("https://example.com/a.png")?.hostname).toBe("example.com");
    expect(() => parseReferenceUrl("http://example.com/a.png")).toThrow(/https/);
    expect(() => parseReferenceUrl("https://localhost/a.png")).toThrow(/not allowed/);
    expect(() => parseReferenceUrl("https://user:pw@example.com/a.png")).toThrow(/credentials/);
    expect(() => parseReferenceUrl("not a url")).toThrow(/valid/);
  });
});

describe("taste proposals need three real signals", () => {
  const evidence: TasteEvidence = {
    lines: [
      { id: "l1", text: "ten more bed jokes", lever: "new", produced: [1, 2, 3], approved: [1, 2], duds: [3], sent: [] },
      { id: "l2", text: "3, remake without text", lever: "edit", produced: [4], approved: [4], duds: [], sent: [4] },
      { id: "l3", text: "more deadpan", lever: "new", produced: [5, 6], approved: [], duds: [5, 6], sent: [] },
    ],
    sellers: [{ id: "s1", title: "Bed Owner", species: "dog", humour: "dry", style: "editorial-deadpan", sales: 12 }],
    existing: ["No speech bubbles."],
  };

  it("drops rules with fewer than three distinct valid signals, invented ids, and duplicates of existing rules", () => {
    const kept = filterProposals(
      [
        { rule: "Keep the picture wordless; the pose carries the joke.", signals: ["A:1", "A:2", "S:4", "A:1"] },
        { rule: "Prefer dogs on beds.", signals: ["A:1", "A:99"] },
        { rule: "Lean dry over unhinged.", signals: ["D:5", "D:6", "SELL:s1", "L:nope"] },
        { rule: "no speech bubbles", signals: ["A:1", "A:2", "A:4"] },
        { rule: "", signals: ["A:1", "A:2", "A:4"] },
      ],
      evidence,
    );
    expect(kept.map((rule) => rule.text)).toEqual(["Keep the picture wordless; the pose carries the joke.", "Lean dry over unhinged."]);
    expect(kept[0].signals).toEqual(["A:1", "A:2", "S:4"]);
    expect(kept[1].signals).toEqual(["D:5", "D:6", "SELL:s1"]);
  });

  it("evidence text cites ids the filter will accept", () => {
    const text = buildProposeUser(evidence);
    expect(text).toContain("L:l1 [new]");
    expect(text).toContain("SELL:s1");
    expect(text).toContain("EXISTING RULES:\n- No speech bubbles.");
  });
});
