import { describe, it, expect } from "vitest";
import { computeNextVersion } from "../../scripts/bump-version.mjs";

describe("Android base-50 patch rollover versioning", () => {
  it("rolls 1.0.49 over to 1.1.0", () => {
    expect(computeNextVersion("1.0.49")).toBe("1.1.0");
  });

  it("rolls 1.0.50 over to 1.1.1 and 1.0.57 to 1.1.8", () => {
    expect(computeNextVersion("1.0.50")).toBe("1.1.1");
    expect(computeNextVersion("1.0.57")).toBe("1.1.8");
    expect(computeNextVersion("1.0.58")).toBe("1.1.9");
  });

  it("rolls 1.1.49 over to 1.2.0 and increments normal versions normally", () => {
    expect(computeNextVersion("1.1.49")).toBe("1.2.0");
    expect(computeNextVersion("1.1.8")).toBe("1.1.9");
  });
});
