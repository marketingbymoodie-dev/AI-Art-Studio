import { describe, expect, it } from "vitest";
import {
  compositePetRegion,
  edgeEnergy,
  MY_PET_BODY_PHOTO_MESSAGE,
  MY_PET_POSE_REJECTED_MESSAGE,
  myPetElementsCheckPass,
  myPetKeepElementsCheckText,
  myPetPawCheckPass,
  myPetPawMissKind,
  myPetQualityRejection,
  myPetQualityRetryAllowed,
  myPetShopperRejectionMessage,
  petPhotoOmitsBody,
  parsePetMask,
  poseNotePawCounts,
  resolvedPetMask,
} from "./myPetQuality";

function solid(width: number, height: number, rgba: [number, number, number, number]): Uint8Array {
  const out = new Uint8Array(width * height * 4);
  for (let i = 0; i < out.length; i += 4) {
    out[i] = rgba[0];
    out[i + 1] = rgba[1];
    out[i + 2] = rgba[2];
    out[i + 3] = rgba[3];
  }
  return out;
}

describe("pet mask composite", () => {
  it("keeps every pixel outside the box, including lettering", () => {
    const original = solid(4, 4, [10, 20, 30, 255]);
    original[0] = 255;
    const edited = solid(4, 4, [9, 9, 9, 255]);
    const mask = parsePetMask({ x: 0.5, y: 0.5, w: 0.5, h: 0.5, letteringOverlapsPet: false });
    expect(mask).not.toBeNull();
    const out = compositePetRegion(original, edited, 4, 4, resolvedPetMask(mask!));
    expect(out[0]).toBe(255);
    expect(out[1]).toBe(20);
    const inside = (2 * 4 + 2) * 4;
    expect(out[inside]).toBe(9);
  });

  it("applies the operator nudge before copying", () => {
    const mask = parsePetMask({ x: 0.1, y: 0.1, w: 0.2, h: 0.2, nudgeX: 0.1, nudgeY: 0, nudgeW: 0, nudgeH: 0 });
    expect(resolvedPetMask(mask!)).toMatchObject({ x: 0.2, y: 0.1, w: 0.2, h: 0.2 });
  });

  it("allows one quality retry and never a second", () => {
    expect(myPetQualityRetryAllowed(true, false)).toBe(true);
    expect(myPetQualityRetryAllowed(true, true)).toBe(false);
    expect(myPetQualityRetryAllowed(false, false)).toBe(false);
  });

  it("fails the keep-elements check only when a listed element is missing or changed", () => {
    expect(myPetElementsCheckPass({ note: "", elementsMatch: false })).toEqual({ pass: true, reason: "" });
    expect(myPetElementsCheckPass({
      note: "Keep the thin black rectangular frame.",
      elementsMatch: true,
    }).pass).toBe(true);
    const missed = myPetElementsCheckPass({
      note: "Keep the thin black rectangular frame.",
      elementsMatch: false,
    });
    expect(missed.pass).toBe(false);
    expect(missed.reason).toContain("missing or changed");
  });

  it("tells the vision check to fail missing or different lettering", () => {
    const text = myPetKeepElementsCheckText(
      'Required lettering: "NICE SOCKS" in bold black capitals directly above the frame, and "TAKE THEM OFF" in bold black capitals directly below the frame.',
    );
    expect(text).toContain("elementsMatch is false when that wording is missing");
    expect(text).toContain("when any word is different");
    expect(text).toContain("not in the stated position");
    const dropped = myPetElementsCheckPass({
      note: 'Required lettering: "TAKE THEM OFF" directly below the frame.',
      elementsMatch: false,
    });
    expect(dropped.pass).toBe(false);
  });
});

describe("pose paw counts", () => {
  const note = "Visible front paws: 2. Visible hind paws: 0. Left front paw: raised, holding the strings.";

  it("reads the totals from the pose note", () => {
    expect(poseNotePawCounts(note)).toEqual({ front: 2, hind: 0 });
  });

  it("fails when a visible paw count does not match the note", () => {
    const verdict = myPetPawCheckPass({
      note,
      visibleFrontPaws: 3,
      visibleHindPaws: 0,
      frontMatch: false,
      hindMatch: true,
    });
    expect(verdict.pass).toBe(false);
    expect(verdict.reason).toContain("Visible front paws 3 (note 2)");
  });

  it("fails when the counts match but a paw is in the wrong place or holding the wrong thing", () => {
    const verdict = myPetPawCheckPass({
      note,
      visibleFrontPaws: 2,
      visibleHindPaws: 0,
      frontMatch: false,
      hindMatch: true,
    });
    expect(verdict.pass).toBe(false);
    expect(verdict.reason).toContain("position");
  });

  it("passes only when both counts and both positions match", () => {
    expect(myPetPawCheckPass({
      note,
      visibleFrontPaws: 2,
      visibleHindPaws: 0,
      frontMatch: true,
      hindMatch: true,
    }).pass).toBe(true);
  });

  it("treats a different species as neither an extra paw nor a position miss when the paws match", () => {
    expect(myPetPawMissKind({
      note,
      visibleFrontPaws: 2,
      visibleHindPaws: 0,
      frontMatch: true,
      hindMatch: true,
    })).toEqual({ extraPaw: false, positionMiss: false });
  });

  it("accepts a good design when the pose note is empty, and ignores a double-counted 4/4 reply", () => {
    const verdict = myPetPawCheckPass({
      note: "",
      visibleFrontPaws: 4,
      visibleHindPaws: 4,
      frontMatch: false,
      hindMatch: false,
    });
    expect(verdict.pass).toBe(true);
    expect(myPetPawMissKind({
      note: "",
      visibleFrontPaws: 4,
      visibleHindPaws: 4,
      frontMatch: false,
      hindMatch: false,
    })).toEqual({ extraPaw: false, positionMiss: false });
    expect(myPetElementsCheckPass({ note: "", elementsMatch: true }).pass).toBe(true);
    expect(myPetQualityRejection({ note: "", posePass: true, elementsPass: true })).toBeNull();
  });

  it("still rejects an extra paw or the wrong position when the pose note has counts", () => {
    const extra = myPetPawCheckPass({
      note,
      visibleFrontPaws: 3,
      visibleHindPaws: 0,
      frontMatch: false,
      hindMatch: true,
    });
    expect(extra.pass).toBe(false);
    expect(myPetQualityRejection({ note, posePass: false, elementsPass: true })).toBe(
      "rejected: pose mismatch (note present)",
    );
    const wrongPlace = myPetPawCheckPass({
      note,
      visibleFrontPaws: 2,
      visibleHindPaws: 0,
      frontMatch: false,
      hindMatch: true,
    });
    expect(wrongPlace.pass).toBe(false);
    expect(wrongPlace.reason).toContain("position");
  });

  it("accepts a good design when the pose note counts and positions match", () => {
    const verdict = myPetPawCheckPass({
      note,
      visibleFrontPaws: 2,
      visibleHindPaws: 0,
      frontMatch: true,
      hindMatch: true,
    });
    expect(verdict.pass).toBe(true);
    expect(myPetQualityRejection({ note, posePass: true, elementsPass: true })).toBeNull();
  });

  it("rejects a missing element without calling it a pose mismatch when the note has no counts", () => {
    const noteWithoutCounts = "Standing over two bones. The bones are not held.";
    expect(myPetPawCheckPass({
      note: noteWithoutCounts,
      visibleFrontPaws: 4,
      visibleHindPaws: 4,
      frontMatch: false,
      hindMatch: false,
    }).pass).toBe(true);
    expect(myPetQualityRejection({
      note: noteWithoutCounts,
      posePass: true,
      elementsPass: false,
    })).toBe("rejected: elements missing");
  });

  it("marks an extra paw separately from a paw in the wrong place", () => {
    expect(myPetPawMissKind({
      note,
      visibleFrontPaws: 3,
      visibleHindPaws: 0,
      frontMatch: false,
      hindMatch: true,
    }).extraPaw).toBe(true);
    expect(myPetPawMissKind({
      note,
      visibleFrontPaws: 2,
      visibleHindPaws: 0,
      frontMatch: false,
      hindMatch: true,
    })).toEqual({ extraPaw: false, positionMiss: true });
  });
});

describe("shopper rejection message", () => {
  const faceOnly = "A cat. Not visible: hindquarters, back legs, tail, and any lower body beyond the chest.";

  it("asks for more of the body when the photo hides it and a paw position is missed", () => {
    expect(petPhotoOmitsBody(faceOnly)).toBe(true);
    expect(myPetShopperRejectionMessage({
      petDescription: faceOnly,
      elementsPass: true,
      extraPaw: false,
      positionMiss: true,
    })).toBe(MY_PET_BODY_PHOTO_MESSAGE);
  });

  it("keeps the pose message for an extra paw, a missing element, or a full-body photo", () => {
    expect(myPetShopperRejectionMessage({
      petDescription: faceOnly,
      elementsPass: true,
      extraPaw: true,
      positionMiss: true,
    })).toBe(MY_PET_POSE_REJECTED_MESSAGE);
    expect(myPetShopperRejectionMessage({
      petDescription: faceOnly,
      elementsPass: false,
      extraPaw: false,
      positionMiss: true,
    })).toBe(MY_PET_POSE_REJECTED_MESSAGE);
    expect(myPetShopperRejectionMessage({
      petDescription: "A dog standing, all four paws visible.",
      elementsPass: true,
      extraPaw: false,
      positionMiss: true,
    })).toBe(MY_PET_POSE_REJECTED_MESSAGE);
  });
});

describe("edge energy", () => {
  it("drops when a hard edge is softened and stays put when pixels are copied", () => {
    const sharp = solid(4, 1, [0, 0, 0, 255]);
    sharp[0] = 255;
    sharp[1] = 255;
    sharp[2] = 255;
    const soft = new Uint8Array(sharp);
    soft[4] = 128;
    soft[5] = 128;
    soft[6] = 128;
    const sharpEnergy = edgeEnergy(sharp, 4, 1);
    const softEnergy = edgeEnergy(soft, 4, 1);
    expect(sharpEnergy).toBeGreaterThan(softEnergy);
    const copy = new Uint8Array(sharp);
    expect(edgeEnergy(copy, 4, 1)).toBe(sharpEnergy);
  });
});
