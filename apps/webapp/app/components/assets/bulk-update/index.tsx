/**
 * @file Entry point for the bulk asset update page (/assets/import-update).
 * Renders instructional UI explaining the CSV-based bulk update workflow
 * and embeds the {@link UpdateImportForm} for the upload/preview/apply flow.
 *
 * @see {@link file://./form.tsx} Upload/preview/apply orchestration
 * @see {@link file://./../../../routes/_layout+/assets.import-update.tsx} Route handler
 */
import { useState } from "react";
import { UpdateImportForm } from "./form";
import Icon from "../../icons/icon";
import { Button } from "../../shared/button";

/**
 * Main content component for the bulk asset update page.
 * Displays step-by-step instructions (collapsible after analysis)
 * and embeds the CSV upload form.
 */
export const ImportUpdateContent = () => {
  const [showInstructions, setShowInstructions] = useState(true);

  return (
    <div className="w-full text-left">
      <h3>批量更新设备</h3>
      <p>
        在 Excel 或 Google Sheets 中编辑设备信息，然后上传
        CSV。保存前会先展示将要变更的内容。
      </p>

      {showInstructions ? (
        <>
          <div className="my-4 flex items-center gap-3 rounded-md border border-gray-200 bg-gray-50 p-4">
            <Icon
              icon="download"
              size="xs"
              className="shrink-0 text-gray-500"
            />
            <div className="flex-1">
              <p className="text-[14px] text-gray-600">
                <b>第 1 步：</b>前往{" "}
                <Button variant="link" to="/assets">
                  设备列表
                </Button>
                ，选择要更新的设备并导出。导出时选择 <b>可导入</b>{" "}
                格式，其中包含匹配设备所需的设备 ID。
              </p>
            </div>
            <Button variant="secondary" to="/assets">
              前往设备列表
            </Button>
          </div>

          <div className="my-5 flex flex-col gap-4">
            <div className="flex gap-3">
              <Icon
                icon="pen"
                size="xs"
                className="mt-0.5 shrink-0 text-gray-500"
              />
              <div>
                <h5 className="font-semibold">可更新的内容</h5>
                <p className="text-[14px] text-gray-600">
                  名称、描述、分类、位置、标签、价值、是否可预约、
                  <b>设备型号</b>
                  ，以及自定义字段（文本、布尔、日期、选项、数字、金额）。
                </p>
                <p className="mt-1 text-[14px] text-gray-600">
                  <b>设备型号</b>
                  按名称匹配（不区分大小写），不存在时自动创建；仅适用于
                  <b>单件跟踪的设备</b>
                  。按数量跟踪的设备会跳过该单元格并给出警告，其余列仍会生效。
                </p>
                <p className="mt-1 text-[14px] text-gray-600">
                  <b>按数量跟踪</b>
                  的设备还可更新数量、最低数量、计量单位和消耗类型；这些列在单件跟踪设备上会被忽略。
                </p>
                <p className="mt-1 text-[14px] text-gray-600">
                  <b>数量列注意：</b>取决于导出格式。<b>可导入</b>
                  格式已包含最低数量、计量单位和消耗类型，数量也是纯数字，可直接重新上传；
                  <b>标准</b>格式在有计量单位时会把数量写成{" "}
                  <code>10 boxes</code>
                  ，重新上传前需去掉单位，否则该行数量更新会失败。
                </p>
                <p className="mt-1 text-[14px] text-gray-600">
                  <b>暂不支持：</b>状态、套件和保管关系不能通过 CSV
                  批量更新；跟踪方式在设备创建后固定。文件中出现这些列会被安全跳过。
                </p>
              </div>
            </div>

            <div className="flex gap-3">
              <Icon
                icon="check"
                size="xs"
                className="mt-0.5 shrink-0 text-gray-500"
              />
              <div>
                <h5 className="font-semibold">空单元格会清除值</h5>
                <p className="text-[14px] text-gray-600">
                  字段已有值时，留空会清除该值；原本为空的字段保持不变。名称、描述和布尔字段（是/否）不能被清除。
                </p>
                <p className="mt-1 text-[14px] text-gray-600">
                  <b>例外：</b>
                  设备型号、数量、最低数量、计量单位和消耗类型不会因空单元格被清除，需在设备详情中修改。
                </p>
              </div>
            </div>

            <div className="flex gap-3">
              <Icon
                icon="asset"
                size="xs"
                className="mt-0.5 shrink-0 text-gray-500"
              />
              <div>
                <h5 className="font-semibold">设备匹配方式</h5>
                <p className="text-[14px] text-gray-600">
                  通过 <b>设备 ID</b> 或 <b>ID</b>{" "}
                  匹配，请保留这些列。不存在的分类、位置、标签和设备型号会自动创建。
                </p>
              </div>
            </div>

            <div className="flex gap-3">
              <Icon
                icon="settings"
                size="xs"
                className="mt-0.5 shrink-0 text-gray-500"
              />
              <div>
                <h5 className="font-semibold">限制</h5>
                <p className="text-[14px] text-gray-600">
                  每个文件最多更新 <b>1,000 台设备</b>；更多请拆分为多个 CSV。
                </p>
              </div>
            </div>
          </div>

          <p className="text-[14px] text-gray-500">
            <b>提示：</b>只需批量修改一个字段？在{" "}
            <Button variant="link" to="/assets">
              设备列表
            </Button>{" "}
            中选择设备并使用<b>操作</b>，无需 CSV。
          </p>

          <p className="mt-1 text-[14px] text-gray-400">
            想改为创建设备？{" "}
            <Button variant="link" to="/assets/import">
              使用标准导入
            </Button>
          </p>
        </>
      ) : (
        <button
          type="button"
          className="my-2 text-sm text-gray-500 underline"
          onClick={() => setShowInstructions(true)}
        >
          显示说明
        </button>
      )}

      <UpdateImportForm
        onStageChange={(stage) => {
          if (stage === "preview" || stage === "results") {
            setShowInstructions(false);
          } else if (stage === "upload") {
            setShowInstructions(true);
          }
        }}
      />
    </div>
  );
};
