import { useAtomValue } from "jotai";
import { useZorm } from "react-zorm";
import { z } from "zod";
import { selectedBulkItemsAtom } from "~/atoms/list";
import { isQuantityTracked } from "~/modules/asset/utils";
import { AssetQuantitiesSchema } from "~/utils/asset-quantities-schema";
import { BulkUpdateDialogContent } from "../bulk-update-dialog/bulk-update-dialog";
import { Button } from "../shared/button";
import { WarningBox } from "../shared/warning-box";

export const BulkReleaseCustodySchema = z.object({
  assetIds: z.array(z.string()).min(1),
  /**
   * Units per quantity-tracked asset, sent only by the scanner, which shows a
   * quantity input on each scanned row. This dialog selects rows on the assets
   * index, where there is nowhere to say how many units come back, so it sends
   * nothing and those assets keep being skipped.
   */
  quantities: AssetQuantitiesSchema,
});

export default function BulkReleaseCustodyDialog() {
  const zo = useZorm("BulkReleaseCustody", BulkReleaseCustodySchema);

  const selectedItems = useAtomValue(selectedBulkItemsAtom);
  const quantityTrackedCount = selectedItems.filter((item) =>
    isQuantityTracked(item)
  ).length;

  return (
    <BulkUpdateDialogContent
      ref={zo.ref}
      type="release-custody"
      title="批量解除设备保管"
      description="确定要解除所有所选设备的保管吗？"
      actionUrl="/api/assets/bulk-release-custody"
      arrayFieldId="assetIds"
    >
      {({ disabled, handleCloseDialog, fetcherError }) => (
        <div className="modal-content-wrapper">
          {quantityTrackedCount > 0 ? (
            <div className="mb-4">
              <WarningBox>
                <span>
                  所选设备中有 {quantityTrackedCount} 台按数量跟踪的设备将被跳过。
                  按数量跟踪的设备需要逐台解除保管。
                </span>
              </WarningBox>
            </div>
          ) : null}
          {fetcherError ? (
            <p className="mb-2 text-sm text-error-500">{fetcherError}</p>
          ) : null}

          <div className="flex gap-3">
            <Button
              type="button"
              variant="secondary"
              width="full"
              disabled={disabled}
              onClick={handleCloseDialog}
            >
              取消
            </Button>
            <Button
              type="submit"
              variant="primary"
              width="full"
              disabled={disabled}
            >
              确认
            </Button>
          </div>
        </div>
      )}
    </BulkUpdateDialogContent>
  );
}
