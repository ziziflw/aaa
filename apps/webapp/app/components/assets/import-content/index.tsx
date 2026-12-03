/**
 * @file Content import page body.
 *
 * Renders the import instructions (CSV rules, custom fields, QR codes,
 * barcodes, quantity-tracked columns) followed by the upload, preview and
 * confirm flow. Confirming queues a background import and leaves this page for
 * its progress view.
 *
 * One import runs per workspace at a time. While one is queued or running the
 * page shows its live progress at the top and holds the upload form; both
 * clear as soon as the polled status reaches COMPLETED or FAILED.
 *
 * @see {@link file://./flow.tsx} Upload, preview and confirm stages
 * @see {@link file://./../../../routes/_layout+/assets.import.tsx} Route handler
 */
import { formatCount } from "~/modules/asset-import/format";
import type { AssetImportStatusPayload } from "~/modules/asset-import/types";
import { useBarcodePermissions } from "~/utils/permissions/use-barcode-permissions";
import { ContentImportFlow } from "./flow";
import { isActiveStatus, useAssetImportStatus } from "./import-progress";
import Icon from "../../icons/icon";
import { Button } from "../../shared/button";
import When from "../../when/when";

/** Props for {@link ImportContent}. */
type ImportContentProps = {
  /** The workspace's QUEUED or RUNNING import from the loader, if any. */
  runningImport: AssetImportStatusPayload | null;
};

/**
 * Main content component for the CSV asset import page. Displays
 * instructions, rules and the upload flow, held while another import runs.
 *
 * @param props - See {@link ImportContentProps}
 */
export const ImportContent = ({ runningImport }: ImportContentProps) =>
  runningImport ? (
    <ImportContentWithRunningImport runningImport={runningImport} />
  ) : (
    <ImportContentBody runningStatus={null} />
  );

/**
 * Follows the running import and passes its live status down while it is
 * still active. Split out so polling only runs when there is an import.
 *
 * @param props.runningImport - The import from the loader
 */
function ImportContentWithRunningImport({
  runningImport,
}: {
  runningImport: AssetImportStatusPayload;
}) {
  const status = useAssetImportStatus(runningImport.id, runningImport);
  return (
    <ImportContentBody
      runningStatus={isActiveStatus(status.status) ? status : null}
    />
  );
}

/**
 * Notice that another import is running, with a link to its progress page.
 * Not a live region: the count changes on every poll.
 *
 * @param props.status - Live status of the running import
 */
function RunningImportBox({ status }: { status: AssetImportStatusPayload }) {
  return (
    <div className="my-4 flex flex-col gap-3 rounded border border-primary-200 bg-primary-25 p-3 text-sm text-primary-700 sm:flex-row sm:items-center sm:justify-between">
      <p>
        An import is running ({formatCount(status.processedRows)} of{" "}
        {formatCount(status.totalRows)}). You can upload another file when it
        finishes.
      </p>
      <Button
        to={`/assets/import/${status.id}`}
        variant="secondary"
        size="xs"
        className="shrink-0"
      >
        View progress
      </Button>
    </div>
  );
}

/**
 * The page body.
 *
 * @param props.runningStatus - Live status of an active import that holds the
 * upload form, or null when the form is open
 */
function ImportContentBody({
  runningStatus,
}: {
  runningStatus: AssetImportStatusPayload | null;
}) {
  const { canUseBarcodes } = useBarcodePermissions();

  return (
    <div className="w-full text-left">
      <h3>导入设备</h3>

      {runningStatus ? <RunningImportBox status={runningStatus} /> : null}

      {/* Intent fork */}
      <div className="my-4 flex gap-3 rounded-md border border-gray-200 bg-gray-50 p-4">
        <Icon
          icon="switch"
          size="xs"
          className="mt-0.5 shrink-0 text-gray-500"
        />
        <p className="text-[14px] text-gray-600">
          <b>想更新已有设备？</b>如果已从设备列表导出并在 Excel
          中修改，可重新导入以批量更新。{" "}
          <Button variant="link" to="/assets/import-update">
            前往批量更新 →
          </Button>
        </p>
      </div>

      <h4>通过 CSV 创建设备</h4>
      <p>
        上传 CSV 文件以创建设备。可先使用{" "}
        <Button
          variant="link"
          to={
            canUseBarcodes
              ? "/static/shelf.nu-example-asset-import-from-content-with-barcodes.csv"
              : "/static/shelf.nu-example-asset-import-from-content.csv"
          }
          target="_blank"
          download
        >
          CSV 模板
        </Button>{" "}
        - 每一行都会创建一台新设备。
      </p>

      <p className="my-4 text-[14px] text-gray-600">
        已有其他工具的表格？可直接上传。导入前会先确认每一列映射到哪个 Shelf
        字段。
      </p>

      <div className="my-5 flex flex-col gap-4">
        {/* Base rules */}
        <div className="flex gap-3">
          <Icon
            icon="write"
            size="xs"
            className="mt-0.5 shrink-0 text-gray-500"
          />
          <div>
            <h5 className="font-semibold">基本规则</h5>
            <ul className="list-inside list-disc text-[14px] text-gray-600">
              <li>
                使用 <b>逗号 (,)</b> 或 <b>分号 (;)</b> 作为分隔符
              </li>
              <li>
                如 <b>套件、分类、位置、保管人</b>{" "}
                等列填写关联项名称；不存在时会自动创建
              </li>
              <li>
                <b>标签</b>可用逗号分隔；不存在的标签会自动创建
              </li>
              <li>
                每一行都会创建<b>新</b>设备，已有设备不会被合并或覆盖
              </li>
              <li>
                如需导入库存耗材（箱子、电池、紧固件）或将物品关联到可复用设备型号，请查看下方
                <b>“按数量跟踪的设备”</b>
              </li>
            </ul>
          </div>
        </div>

        {/* Custom fields */}
        <div className="flex gap-3">
          <Icon
            icon="settings"
            size="xs"
            className="mt-0.5 shrink-0 text-gray-500"
          />
          <div>
            <h5 className="font-semibold">自定义字段</h5>
            <p className="text-[14px] text-gray-600">
              列标题以 <b>"cf: "</b> 开头，并在逗号后填写类型。支持：
            </p>
            <ul className="list-inside list-disc pl-2 text-[14px] text-gray-600">
              <li>
                <b>text</b>（默认）、<b>boolean</b>、<b>option</b>、
                <b>multiline text</b>
              </li>
              <li>
                <b>date</b> - 格式必须为 YYYY-MM-DD
              </li>
              <li>
                <b>amount</b> - 货币数值，不带符号（如 1234.56）
              </li>
              <li>
                <b>number</b> - 数值，可为负数
              </li>
            </ul>
            <p className="mt-1 text-[14px] text-gray-600">
              示例表头：<b>"cf:purchase date, type:date"</b>
            </p>
          </div>
        </div>

        {/* QR codes */}
        <div className="flex gap-3">
          <Icon
            icon="scanQR"
            size="xs"
            className="mt-0.5 shrink-0 text-gray-500"
          />
          <div>
            <h5 className="font-semibold">二维码</h5>
            <p className="text-[14px] text-gray-600">
              可为每台设备关联 Shelf
              二维码。适用于已有印刷二维码并希望绑定到导入设备的情况。限制：
            </p>
            <ul className="list-inside list-disc pl-2 text-[14px] text-gray-600">
              <li>
                <b>二维码已存在</b> - 必须已在 Shelf 中
              </li>
              <li>
                <b>不可重复</b> - 每台设备的 qrId 必须唯一
              </li>
              <li>
                <b>不可已关联</b> - qrId 不能已关联其他设备或套件
              </li>
              <li>
                <b>二维码归属</b> - 必须未认领或属于当前工作空间
              </li>
            </ul>
            <p className="mt-1 text-[14px] text-gray-600">
              未提供 <b>"qrId"</b>{" "}
              时会自动生成新二维码。需要未认领或未关联的二维码？联系支持获取。
            </p>
          </div>
        </div>

        {/* Barcodes */}
        <When truthy={canUseBarcodes}>
          <div className="flex gap-3">
            <Icon
              icon="barcode"
              size="xs"
              className="mt-0.5 shrink-0 text-gray-500"
            />
            <div>
              <h5 className="font-semibold">条码</h5>
              <p className="text-[14px] text-gray-600">
                使用以下列导入带条码的设备：
              </p>
              <ul className="list-inside list-disc pl-2 text-[14px] text-gray-600">
                <li>
                  <b>barcode_Code128</b> - 4-40 characters, supports letters,
                  numbers, and symbols
                </li>
                <li>
                  <b>barcode_Code39</b> - 4-43 characters
                </li>
                <li>
                  <b>barcode_DataMatrix</b> - 4-100 characters
                </li>
                <li>
                  <b>barcode_ExternalQR</b> - 1-2048 characters (URLs, text, or
                  any external QR content)
                </li>
                <li>
                  <b>barcode_EAN13</b> - 13-digit product identification codes
                </li>
              </ul>
              <p className="mt-1 text-[14px] text-gray-600">
                <b>Rules:</b> Use comma separation for multiple barcodes of the
                same type (e.g., "ABC123,DEF456"). Each value must be unique in
                your organization. Code39 and DataMatrix allow only letters and
                numbers; Code128 supports most symbols. Values are automatically
                converted to uppercase. Leave barcode columns empty if you don't
                want to assign barcodes. Enter External QR values exactly as the
                label encodes them, including https://.
              </p>
            </div>
          </div>
        </When>

        {/* Quantity-tracked assets + asset model columns */}
        <div className="flex gap-3">
          <Icon
            icon="asset"
            size="xs"
            className="mt-0.5 shrink-0 text-gray-500"
          />
          <div>
            <h5 className="font-semibold">按数量跟踪的设备</h5>
            <p className="text-[14px] text-gray-600">
              六个可选列可用于导入库存耗材（箱子、电池、紧固件），并将单件跟踪的设备关联到可复用设备型号：
            </p>
            <ul className="list-inside list-disc pl-2 text-[14px] text-gray-600">
              <li>
                <b>type</b> - <code>INDIVIDUAL</code> (the default if the column
                is missing or the cell is blank) or{" "}
                <code>QUANTITY_TRACKED</code>. On <b>update</b> imports, the
                cell is silently ignored - type cannot be changed once an asset
                exists.
              </li>
              <li>
                <b>quantity</b> - required, must be a positive integer when{" "}
                <code>type = QUANTITY_TRACKED</code>. Ignored on{" "}
                <code>INDIVIDUAL</code> rows.
              </li>
              <li>
                <b>minQuantity</b> - optional non-negative integer; sets the
                low-stock alert threshold. Ignored on <code>INDIVIDUAL</code>{" "}
                rows.
              </li>
              <li>
                <b>unitOfMeasure</b> - optional free-text label (e.g.{" "}
                <code>boxes</code>, <code>liters</code>, <code>kg</code>).
                Markdoc injection characters (<code>{"{"}</code>, <code>%</code>
                , <code>{"}"}</code>) are stripped.
              </li>
              <li>
                <b>consumptionType</b> - required when{" "}
                <code>type = QUANTITY_TRACKED</code>. <code>ONE_WAY</code>{" "}
                (consumed on checkout, no return) or <code>TWO_WAY</code>{" "}
                (returned with a consumption report). Ignored on{" "}
                <code>INDIVIDUAL</code> rows.
              </li>
              <li>
                <b>assetModel</b> - optional asset model name; created
                automatically (case-insensitive lookup) if it doesn't exist yet.{" "}
                <b>INDIVIDUAL rows only</b> - on a <code>QUANTITY_TRACKED</code>{" "}
                row during update, the cell is skipped with a warning and the
                rest of the row still applies.
              </li>
            </ul>
            <p className="mt-1 text-[14px] text-gray-600">
              <b>Tip:</b> the downloaded template above already contains one{" "}
              <code>INDIVIDUAL</code> example with an <code>assetModel</code>{" "}
              and one <code>QUANTITY_TRACKED</code> example with{" "}
              <code>quantity</code> and <code>consumptionType</code> filled in.
            </p>
          </div>
        </div>

        {/* Extra considerations */}
        <div className="flex gap-3">
          <Icon
            icon="question"
            size="xs"
            className="mt-0.5 shrink-0 text-gray-500"
          />
          <div>
            <h5 className="font-semibold">注意事项</h5>
            <ul className="list-inside list-disc text-[14px] text-gray-600">
              <li>第一行作为列标题，不会被导入</li>
              <li>
                导入前会校验文件；如有无效行，则不会创建任何数据，并列出所有待修复问题
              </li>
            </ul>
          </div>
        </div>
      </div>

      <p className="text-[14px] text-gray-500">
        需要帮助准备文件？可使用{" "}
        <Button
          variant="link"
          to="https://www.shelf.nu/csv-helper"
          target="_blank"
        >
          CSV 辅助工具
        </Button>
        .
      </p>

      <ContentImportFlow uploadBlocked={!!runningStatus} />
    </div>
  );
}
