import { describe, expect, it } from "vitest";
import { bookingDraftVisibilityClause } from "./draft-visibility";

describe("bookingDraftVisibilityClause", () => {
  it("limits drafts to their creator by default", () => {
    expect(bookingDraftVisibilityClause("user-1")).toEqual({
      OR: [
        { status: { not: "DRAFT" } },
        { AND: [{ status: "DRAFT" }, { creatorId: "user-1" }] },
      ],
    });
  });

  it("does not restrict drafts for roles that manage all bookings", () => {
    expect(bookingDraftVisibilityClause("user-1", true)).toEqual({});
  });
});
