import { describe, expect, it } from "vitest";
import { readBookingManageSelectionState } from "./booking-manage-selection";

describe("readBookingManageSelectionState", () => {
  it("returns an empty state for a location without staged selection", () => {
    expect(readBookingManageSelectionState(null)).toEqual({
      assetSelection: undefined,
      assetQuantities: undefined,
      kitSelection: undefined,
    });
  });

  it("keeps the staged asset and kit selections", () => {
    const state = {
      assetSelection: [{ id: "asset-1" }],
      assetQuantities: { "asset-1": 3 },
      kitSelection: [{ id: "kit-1" }],
    };

    expect(readBookingManageSelectionState(state)).toEqual(state);
  });

  it("ignores fields that are not the expected selection shapes", () => {
    expect(
      readBookingManageSelectionState({
        assetSelection: "not-an-array",
        assetQuantities: [{ id: "asset-1" }],
        kitSelection: null,
      })
    ).toEqual({
      assetSelection: undefined,
      assetQuantities: undefined,
      kitSelection: undefined,
    });
  });
});
