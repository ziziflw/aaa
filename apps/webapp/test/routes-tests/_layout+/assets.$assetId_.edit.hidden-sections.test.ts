/**
 * Asset edit route with the custom-field and barcode sections hidden.
 *
 * Hiding a section must not delete stored data: the action ignores submitted
 * field values and gives `updateAsset` no barcode list (an empty list reads as
 * "remove every barcode") and no custom-field values (an empty list keeps the
 * stored values). This guards the save path behind the UI visibility switches.
 *
 * @see {@link file://./../../../app/routes/_layout+/assets.$assetId_.edit.tsx}
 * @see {@link file://./../../../app/utils/ui-visibility.ts}
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { action } from "~/routes/_layout+/assets.$assetId_.edit";

// why: the route pulls the whole asset service graph (Prisma client, Supabase
// storage, permissions); stubbing at the module boundary keeps this a unit test
// of what the action hands to updateAsset.
vi.mock("~/modules/asset/service.server", () => ({
  getAllEntriesForCreateAndEdit: vi.fn(),
  getAsset: vi.fn(),
  updateAsset: vi.fn(),
  updateAssetMainImage: vi.fn().mockResolvedValue(false),
}));
// why: custom field definitions live in Postgres. The hidden-section path must
// not even read them.
vi.mock("~/modules/custom-field/service.server", () => ({
  getActiveCustomFields: vi.fn(),
  getAssetCustomFieldValues: vi.fn(),
}));
vi.mock("~/modules/tag/service.server", () => ({
  buildTagsSet: vi.fn().mockReturnValue({ set: [] }),
}));
vi.mock("~/modules/asset-model/service.server", () => ({
  getAssetModels: vi
    .fn()
    .mockResolvedValue({ assetModels: [], totalAssetModels: 0 }),
}));
vi.mock("~/utils/roles.server", () => ({
  requirePermission: vi.fn(),
}));
vi.mock("~/utils/emitter/send-notification.server", () => ({
  sendNotification: vi.fn(),
}));

import { updateAsset } from "~/modules/asset/service.server";
import { getActiveCustomFields } from "~/modules/custom-field/service.server";
import { requirePermission } from "~/utils/roles.server";

function buildArgs() {
  const body = new URLSearchParams({
    title: "An asset",
    description: "",
    category: "uncategorized",
    "cf-cf1": "submitted custom field",
    "barcodes[0].type": "Code128",
    "barcodes[0].value": "ABC123",
  });

  return {
    request: new Request("http://localhost/assets/asset-1/edit", {
      method: "POST",
      body,
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
    }),
    params: { assetId: "asset-1" },
    context: { getSession: () => ({ userId: "user-1" }) },
  } as unknown as Parameters<typeof action>[0];
}

describe("assets.$assetId_.edit — hidden custom-field and barcode sections", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(updateAsset).mockResolvedValue({
      id: "asset-1",
      title: "An asset",
    } as never);
    vi.mocked(requirePermission).mockResolvedValue({
      organizationId: "org-1",
      canUseBarcodes: true,
    } as Awaited<ReturnType<typeof requirePermission>>);
  });

  it("leaves stored barcodes and custom fields untouched on save", async () => {
    await action(buildArgs());

    expect(getActiveCustomFields).not.toHaveBeenCalled();
    const payload = vi.mocked(updateAsset).mock.calls[0][0];
    expect(payload).toEqual(
      expect.objectContaining({
        customFieldsValues: [],
        barcodes: undefined,
        preferredBarcodeId: undefined,
      })
    );
  });
});
