/**
 * Bulk set reorder point.
 *
 * Writes `Asset.minQuantity` across a selection, or clears it. Mirrors the
 * other bulk-update endpoints: POST only, `asset: update` permission, and the
 * select-all path resolved from the live search params through the shared
 * helper so "select all" honours the filters currently on screen.
 *
 * @see {@link file://../../components/assets/bulk-set-reorder-point-dialog.tsx}
 * @see {@link file://../../modules/asset/service.server.ts} - `bulkUpdateAssetMinQuantity`
 */

import { data, type ActionFunctionArgs } from "react-router";
import { BulkSetReorderPointSchema } from "~/components/assets/bulk-set-reorder-point-dialog";
import { lastAuditDateAccessFor } from "~/modules/asset/last-audit-date-access.server";
import { resolveBookableListScope } from "~/modules/asset/list-scope.server";
import { bulkUpdateAssetMinQuantity } from "~/modules/asset/service.server";
import { CurrentSearchParamsSchema } from "~/modules/asset/utils.server";
import { getAssetIndexSettings } from "~/modules/asset-index-settings/service.server";
import { getClientHint } from "~/utils/client-hints";
import { resolveUserFormatPrefsById } from "~/utils/date-format.server";
import { sendNotification } from "~/utils/emitter/send-notification.server";
import { makeShelfError } from "~/utils/error";
import { assertIsPost, payload, error, parseData } from "~/utils/http.server";
import {
  PermissionAction,
  PermissionEntity,
} from "~/utils/permissions/permission.data";
import { requirePermission } from "~/utils/roles.server";

/**
 * Sets or clears `minQuantity` on the selected quantity-tracked assets.
 *
 * Expects `assetIds` (or the select-all key plus `currentSearchParams`) and
 * `minQuantity`, where a blank value clears it. Individually-tracked and
 * archived assets are never written.
 *
 * @returns `{ success: true }` and a notification stating how many assets
 *   changed, or an error payload with the refusal's status.
 * @throws Never; every failure is returned as an error response.
 */
export async function action({ context, request }: ActionFunctionArgs) {
  const authSession = context.getSession();
  const userId = authSession.userId;

  try {
    assertIsPost(request);

    const formData = await request.formData();

    const {
      organizationId,
      canUseBarcodes,
      role,
      access,
      currentOrganization,
    } = await requirePermission({
      userId,
      request,
      entity: PermissionEntity.asset,
      action: PermissionAction.update,
      // Bulk edits other than location stay closed to the workspace switches.
      matrixOnly: true,
    });

    // Needed to resolve "select all" in advanced mode, where the affected set
    // comes from the saved column/filter settings rather than an id list.
    const settings = await getAssetIndexSettings({
      userId,
      organizationId,
      canUseBarcodes,
      role,
    });

    const { assetIds, minQuantity, currentSearchParams } = parseData(
      formData,
      BulkSetReorderPointSchema.and(CurrentSearchParamsSchema)
    );

    // Acting user's timezone: with "select all" active the affected set is
    // resolved from the current date filters, which must truncate the day in
    // the user's tz (avoids an off-by-one for non-UTC users).
    const { timeZone } = await resolveUserFormatPrefsById(
      userId,
      getClientHint(request)
    );

    const changedCount = await bulkUpdateAssetMinQuantity({
      userId,
      assetIds,
      organizationId,
      minQuantity,
      currentSearchParams,
      settings,
      lastAuditDateAccess: lastAuditDateAccessFor(access, currentOrganization),
      bookableScope: resolveBookableListScope({ access, userId }),
      timeZone,
    });

    // Report what actually happened, not what was attempted. A selection can be
    // entirely individually-tracked assets (skipped, they have no pool), or
    // already hold this threshold, and telling someone it was set when nothing
    // moved is exactly the kind of small lie that costs trust in a bulk action.
    sendNotification(
      changedCount === 0
        ? {
            title: "无需更改",
            message:
              "所选设备都不需要更新。单独跟踪的设备会跳过，已使用该最低数量的设备保持不变。",
            icon: { name: "success", variant: "success" },
            senderId: userId,
          }
        : {
            title:
              minQuantity === null
                ? "最低数量已清除"
                : "最低数量已设置",
            message:
              minQuantity === null
                ? `已清除 ${changedCount} 台设备的最低数量，库存状态将不再据此判断。`
                : `已为 ${changedCount} 台设备设置最低数量，当可用数量降至 ${minQuantity} 或以下时会标记库存状态。`,
            icon: { name: "success", variant: "success" },
            senderId: userId,
          }
    );

    return payload({ success: true });
  } catch (cause) {
    const reason = makeShelfError(cause, { userId });
    return data(error(reason), { status: reason.status });
  }
}
