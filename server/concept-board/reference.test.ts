import { describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import {
  decodeReferenceUpload,
  decodeReferenceUploads,
  extractStyleTraits,
  parseReferenceUrl,
  REFERENCE_UPLOADS_PER_HOUR,
  releaseReferenceUploads,
  reserveReferenceUploads,
  resetReferenceUploadLimitForTests,
  sanitizeStyleTraits,
  styleTraitsText,
} from "./reference";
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
    expect(() => parseReferenceUrl("library:concept-board/refs/11111111-1111-4111-8111-111111111111.jpg")).toThrow(/https/);
  });
});

describe("reference image uploads", () => {
  const tinyJpeg = () => sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 20, g: 40, b: 60 } } }).jpeg().toBuffer();

  it("rejects more than four files", async () => {
    const jpeg = await tinyJpeg();
    await expect(decodeReferenceUploads([jpeg, jpeg, jpeg, jpeg, jpeg])).rejects.toThrow(/Up to 4 reference images/);
  });

  it("rejects a file over 12 MB", async () => {
    const big = Buffer.alloc(12 * 1024 * 1024 + 1);
    big[0] = 0xff; big[1] = 0xd8; big[2] = 0xff;
    await expect(decodeReferenceUpload(big)).rejects.toThrow(/12 MB/);
  });

  it("rejects a file that is not a JPEG, PNG, WebP, or GIF", async () => {
    await expect(decodeReferenceUpload(Buffer.from("%PDF-1.4 not an image"))).rejects.toThrow(/JPEG, PNG, WebP, or GIF/);
  });

  it("rejects an SVG with its own message", async () => {
    const svg = Buffer.from("<svg xmlns=\"http://www.w3.org/2000/svg\"><rect width=\"10\" height=\"10\"/></svg>");
    await expect(decodeReferenceUpload(svg)).rejects.toThrow(/SVG reference images are not accepted/);
  });

  it("rejects a file whose type looks right but sharp cannot decode", async () => {
    const badPng = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from("this is not a png"),
    ]);
    await expect(decodeReferenceUpload(badPng)).rejects.toThrow(/could not be read as an image/);
  });

  it("turns a real JPEG into a JPEG", async () => {
    const out = await decodeReferenceUpload(await tinyJpeg());
    expect(out[0]).toBe(0xff);
    expect(out[1]).toBe(0xd8);
  });

  it("stops a shop at 20 reference images an hour", () => {
    resetReferenceUploadLimitForTests();
    const ids = reserveReferenceUploads("petstage.myshopify.com", REFERENCE_UPLOADS_PER_HOUR, 1_000);
    expect(() => reserveReferenceUploads("petstage.myshopify.com", 1, 1_000)).toThrow(/20 images per hour/);
    reserveReferenceUploads("h7epay-gh.myshopify.com", 1, 1_000);
    releaseReferenceUploads("petstage.myshopify.com", ids.slice(0, 1));
    expect(() => reserveReferenceUploads("petstage.myshopify.com", 1, 1_000)).not.toThrow();
    resetReferenceUploadLimitForTests();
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
