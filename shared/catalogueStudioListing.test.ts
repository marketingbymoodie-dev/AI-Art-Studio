import { describe, expect, it } from "vitest";
import { listingJobKey, parseListingJobKey, tickedListingTypeIds } from "./catalogueStudioListing";

describe("design studio listing ticks", () => {
  const soft = { id: 11, published: false };
  const comfort = { id: 22, published: false };

  it("sends every ticked type, each with its own job key", () => {
    const ids = tickedListingTypeIds([soft, comfort], { 11: true, 22: true }, { 11: ["Black"], 22: ["Navy"] });
    expect(ids).toEqual([11, 22]);
    expect(listingJobKey("cand-1", 11)).toBe("cand-1:11");
    expect(listingJobKey("cand-1", 22)).toBe("cand-1:22");
    expect(listingJobKey("cand-1", 11)).not.toBe(listingJobKey("cand-1", 22));
  });

  it("sends only the ticked type when the other is unticked", () => {
    expect(tickedListingTypeIds([soft, comfort], { 11: true, 22: false }, { 11: ["Black"], 22: ["Navy"] })).toEqual([11]);
  });

  it("skips a type that is already published or has no colour", () => {
    expect(tickedListingTypeIds(
      [{ id: 11, published: true }, { id: 22, published: false }],
      { 11: true, 22: true },
      { 11: ["Black"], 22: [] },
    )).toEqual([]);
  });

  it("reads a per-type job key back to the candidate and the type", () => {
    expect(parseListingJobKey("cand-1:22")).toEqual({ candidateId: "cand-1", productTypeId: 22 });
    expect(parseListingJobKey("cand-1")).toEqual({ candidateId: "cand-1", productTypeId: null });
    expect(parseListingJobKey("550e8400-e29b-41d4-a716-446655440000:22")).toEqual({
      candidateId: "550e8400-e29b-41d4-a716-446655440000",
      productTypeId: 22,
    });
  });
});
