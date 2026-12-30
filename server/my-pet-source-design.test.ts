import { describe, expect, it } from "vitest";
import { jobIdFromMyPetShadowDesignId, myPetSourceTag } from "@shared/myPetSourceDesign";

describe("myPetSourceTag", () => {
  it("stamps the source listing handle", () => {
    expect(myPetSourceTag("nice-socks-what-flavor")).toBe("source:nice-socks-what-flavor");
  });
});

describe("jobIdFromMyPetShadowDesignId", () => {
  it("reads the generation job from a cfg-keyed shadow id", () => {
    expect(jobIdFromMyPetShadowDesignId("job-123::456::render-black-m")).toBe("job-123");
  });
});
