import { useState } from "react";
import { CompassIcon, MapPinIcon, PackageIcon } from "lucide-react";
import { Dialog, DialogPortal } from "~/components/layout/dialog";
import { Button } from "~/components/shared/button";

export function NewAuditInfoDialog() {
  const [open, setOpen] = useState(false);

  const handleClose = () => setOpen(false);

  return (
    <>
      <Button type="button" onClick={() => setOpen(true)}>
        新建盘点
      </Button>
      <DialogPortal>
        <Dialog
          open={open}
          onClose={handleClose}
          className="w-full sm:w-[500px]"
          title={<h3 className="text-lg font-semibold">新建盘点</h3>}
        >
          <div className="px-6 pb-6">
            <p className="mb-6 text-sm text-gray-600">
              盘点用于核对设备是否在指定位置。请选择创建盘点的方式：
            </p>

            <div className="space-y-4">
              {/* From Assets */}
              <div className="rounded-lg border border-gray-200 p-4">
                <div className="flex items-start gap-3">
                  <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-primary-50">
                    <CompassIcon className="size-5 text-primary-600" />
                  </div>
                  <div className="flex-1">
                    <h4 className="mb-1 font-medium text-gray-900">
                      从设备列表创建（高级模式）
                    </h4>
                    <p className="mb-3 text-sm text-gray-600">
                      从库存中选择指定设备加入盘点，适合对特定物品做针对性核对。请在设备列表中使用操作菜单开始。
                    </p>
                    <Button
                      to="/assets"
                      variant="secondary"
                      size="xs"
                      onClick={handleClose}
                    >
                      前往设备列表
                    </Button>
                  </div>
                </div>
              </div>

              {/* From Location */}
              <div className="rounded-lg border border-gray-200 p-4">
                <div className="flex items-start gap-3">
                  <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-blue-50">
                    <MapPinIcon className="size-5 text-blue-600" />
                  </div>
                  <div className="flex-1">
                    <h4 className="mb-1 font-medium text-gray-900">
                      从位置创建
                    </h4>
                    <p className="mb-3 text-sm text-gray-600">
                      盘点一个或多个位置中的设备，适合按房间或区域核对。请在位置页面选择位置，然后选择“操作 → 创建盘点”。
                    </p>
                    <Button
                      to="/locations"
                      variant="secondary"
                      size="xs"
                      onClick={handleClose}
                    >
                      前往位置列表
                    </Button>
                  </div>
                </div>
              </div>

              {/* From Kit */}
              <div className="rounded-lg border border-gray-200 p-4">
                <div className="flex items-start gap-3">
                  <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-green-50">
                    <PackageIcon className="size-5 text-green-600" />
                  </div>
                  <div className="flex-1">
                    <h4 className="mb-1 font-medium text-gray-900">
                      从套件创建
                    </h4>
                    <p className="mb-3 text-sm text-gray-600">
                      盘点一个或多个套件中的设备，适合核对套件内容是否完整。请在套件页面选择套件，然后选择“操作 → 创建盘点”。
                    </p>
                    <Button
                      to="/kits"
                      variant="secondary"
                      size="xs"
                      onClick={handleClose}
                    >
                      前往套件列表
                    </Button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </Dialog>
      </DialogPortal>
    </>
  );
}
