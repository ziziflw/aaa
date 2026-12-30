// @vitest-environment node
/**
 * The personal profile's notes tab is hidden in this deployment.
 *
 * Direct visits to `/me/notes` must land on the visible assets tab instead of
 * rendering the old notes page. The notes loader itself stays in place behind
 * the visibility switch, so these tests stub its data dependencies at the
 * module boundary.
 *
 * @see {@link file://./../../../app/routes/_layout+/me.notes.tsx}
 * @see {@link file://./../../../app/utils/ui-visibility.ts}
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("~/utils/roles.server", () => ({ requirePermission: vi.fn() }));
vi.mock("~/database/db.server", () => ({
  db: { teamMember: { findFirst: vi.fn() } },
}));
vi.mock("~/modules/team-member-note/service.server", () => ({
  getTeamMemberNotes: vi.fn(),
}));
vi.mock("~/modules/link-preview/service.server", () => ({
  getLinkTitles: vi.fn(),
}));
vi.mock("~/components/user/notes", () => ({ UserNotes: () => null }));

import { loader } from "~/routes/_layout+/me.notes";

describe("/me/notes when the personal notes tab is hidden", () => {
  it("redirects to My Assets", async () => {
    const response = (await loader({
      request: new Request("http://localhost/me/notes"),
      context: { getSession: () => ({ userId: "user-1" }) },
      params: {},
    } as unknown as Parameters<typeof loader>[0])) as Response;

    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe("/me/assets");
  });
});
