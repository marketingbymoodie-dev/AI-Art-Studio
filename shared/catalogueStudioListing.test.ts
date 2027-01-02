import { describe, expect, it } from "vitest";
import {
  listingJobKey,
  listingTickAfterToggle,
  parseListingJobKey,
  requestedListingTypeIds,
  tickedListingTypeIds,
} from "./catalogueStudioListing";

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

  it("sends only the left type when the right box is unticked", () => {
    expect(tickedListingTypeIds([soft, comfort], { 11: true, 22: false }, { 11: ["Black"], 22: ["Navy"] })).toEqual([11]);
  });

  it("sends only the right type when the left box is unticked", () => {
    expect(tickedListingTypeIds([soft, comfort], { 11: false, 22: true }, { 11: ["Black"], 22: ["Navy"] })).toEqual([22]);
  });

  it("sends nothing when neither box is ticked", () => {
    expect(tickedListingTypeIds([soft, comfort], { 11: false, 22: false }, { 11: ["Black"], 22: ["Navy"] })).toEqual([]);
    expect(tickedListingTypeIds([soft, comfort], {}, { 11: ["Black"], 22: ["Navy"] })).toEqual([]);
  });

  it("does not resubmit a product that is already published, even when its tick is on", () => {
    expect(tickedListingTypeIds(
      [{ id: 11, published: true }, comfort],
      { 11: true, 22: true },
      { 11: ["Black"], 22: ["Navy"] },
    )).toEqual([22]);
    expect(tickedListingTypeIds(
      [{ id: 11, published: true }, { id: 22, published: true }],
      { 11: true, 22: true },
      { 11: ["Black"], 22: ["Navy"] },
    )).toEqual([]);
  });

  it("reads the ticks after an untick, not the ticks from page load", () => {
    const loaded = { 11: true, 22: true };
    const afterUntick = listingTickAfterToggle(loaded, 22);
    expect(afterUntick).toEqual({ 11: true, 22: false });
    expect(tickedListingTypeIds([soft, comfort], afterUntick, { 11: ["Black"], 22: ["Navy"] })).toEqual([11]);
    const reticked = listingTickAfterToggle(afterUntick, 22);
    expect(tickedListingTypeIds([soft, comfort], reticked, { 11: ["Black"], 22: ["Navy"] })).toEqual([11, 22]);
  });

  it("skips a ticked product that has no colour", () => {
    expect(tickedListingTypeIds([soft, comfort], { 11: true, 22: true }, { 11: ["Black"], 22: [] })).toEqual([11]);
  });

  it("asks the server only for the targets in the request", () => {
    expect(requestedListingTypeIds({ targets: [{ productTypeId: 11 }, { productTypeId: 22 }], productTypeId: 99 })).toEqual([11, 22]);
    expect(requestedListingTypeIds({ targets: [{ productTypeId: 22 }], productTypeId: 11 })).toEqual([22]);
    expect(requestedListingTypeIds({ targets: [], productTypeId: 11 })).toEqual([]);
    expect(requestedListingTypeIds({ productTypeId: 11 })).toEqual([]);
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
