/**
 * Bulk Asset Model Update API
 *
 * Links (or unlinks) every selected asset to a single AssetModel. Backs the
 * "Update asset model" item in the asset index Actions menu.
 *
 * The reported counts are deliberately specific: a select-all can resolve to
 * a different set than the one on screen, and quantity-tracked assets are
 * skipped, so a flat "设备已更新" toast would hide both.
 *
 * @see {@link file://./../../components/assets/bulk-asset-model-update-dialog.tsx} assign dialog
 * @see {@link file://./../../components/assets/bulk-asset-model-remove-dialog.tsx} remove dialog
 * @see {@link file://./../../modules/asset/service.server.ts} `bulkUpdateAssetModel`
 */
import { data, type ActionFunctionArgs } from "react-router";
import { BulkAssetModelActionSchema } from "~/components/assets/bulk-asset-model-update-dialog";
import { lastAuditDateAccessFor } from "~/modules/asset/last-audit-date-access.server";
import { resolveBookableListScope } from "~/modules/asset/list-scope.server";
import { bulkUpdateAssetModel } from "~/modules/asset/service.server";
import { CurrentSearchParamsSchema } from "~/modules/asset/utils.server";
import { getAssetIndexSettings } from "~/modules/asset-index-settings/service.server";
import { getLocale } from "~/utils/client-hints";
import { sendNotification } from "~/utils/emitter/send-notification.server";
import { makeShelfError } from "~/utils/error";
import { assertIsPost, payload, error, parseData } from "~/utils/http.server";
import {
  PermissionAction,
  PermissionEntity,
} from "~/utils/permissions/permission.data";
import { requirePermission } from "~/utils/roles.server";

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

    // Fetch asset index settings to determine mode
    const settings = await getAssetIndexSettings({
      userId,
      organizationId,
      canUseBarcodes,
      role,
    });

    const { assetIds, assetModelId, currentSearchParams } = parseData(
      formData,
      BulkAssetModelActionSchema.and(CurrentSearchParamsSchema)
    );

    const {
      linked,
      resolved,
      updated,
      moved,
      skippedQuantityTracked,
      modelName,
      filled,
    } = await bulkUpdateAssetModel({
      userId,
      assetIds,
      assetModelId,
      organizationId,
      currentSearchParams,
      settings,
      lastAuditDateAccess: lastAuditDateAccessFor(access, currentOrganization),
      locale: getLocale(request),
      currency: currentOrganization.currency,
      bookableScope: resolveBookableListScope({ access, userId }),
    });

    /**
     * Appended when linking, never when unlinking: the service already zeroes
     * the count on the unlink path, where a quantity-tracked asset was never
     * going to change.
     */
    const skippedSuffix =
      skippedQuantityTracked > 0
        ? `已跳过 ${skippedQuantityTracked} 台按数量跟踪的设备。`
        : "";

    /**
     * A zero-row result is a real outcome, not a success. Saying "updated"
     * here would train users to trust a no-op, and a select-all can resolve
     * to a narrower set than the screen shows. The three causes read very
     * differently to the user, so they get their own sentences.
     */
    if (updated === 0) {
      const reason =
        resolved === 0
          ? "当前筛选条件已不再匹配任何设备。"
          : linked
          ? "所选设备已属于该设备型号。"
          : "所选设备均不在任何设备型号中。";

      sendNotification({
        title: "未更新任何设备",
        message: `${reason}${skippedSuffix}`,
        icon: { name: "asset-model", variant: "gray" },
        senderId: userId,
      });

      return data(payload({ success: true }));
    }

    if (linked) {
      /**
       * `moved` is the only warning that another model's book-by-model
       * availability pool just shrank, so it is stated rather than folded
       * into the total.
       */
      const movedSuffix =
        moved > 0
          ? `其中 ${moved} 台已从其他设备型号移入。`
          : "";
      const filledSuffix =
        filled > 0
          ? `已按型号默认值填充其中 ${filled} 台设备的空字段。`
          : "";

      // Branch on `linked`, never on `modelName`: the name is only a label.
      sendNotification({
        title: "设备已归入型号",
        message: `${updated} 台设备已归入型号「${
          modelName || "所选设备型号"
        }」。${movedSuffix}${filledSuffix}${skippedSuffix}`,
        icon: { name: "success", variant: "success" },
        senderId: userId,
      });

      return data(payload({ success: true }));
    }

    sendNotification({
      title: "设备已更新",
      message: `${updated} 台设备已从设备型号中移除。`,
      icon: { name: "success", variant: "success" },
      senderId: userId,
    });

    return data(payload({ success: true }));
  } catch (cause) {
    const reason = makeShelfError(cause, { userId });
    return data(error(reason), { status: reason.status });
  }
}
