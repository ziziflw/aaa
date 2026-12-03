/**
 * @file Preview stage for the bulk asset update import flow.
 * Displays the server-generated diff analysis before changes are applied,
 * including summary stats, validation warnings, new entity creation notices,
 * a spreadsheet-style change grid, and the "I AGREE" confirmation dialog.
 *
 * @see {@link file://./form.tsx} Parent orchestration component
 * @see {@link file://./../../../utils/import-update.server.ts} Server-side preview logic
 */
import type React from "react";
import type useFetcherWithReset from "~/hooks/use-fetcher-with-reset";
import type { action } from "~/routes/_layout+/assets.import-update";
import type { UpdatePreview } from "~/utils/import-update.server";
import {
  formatUnrecognizedColumnLabel,
  PREVIEW_DISPLAY_LIMIT,
} from "./helpers";
import { SummaryPill } from "./shared";
import { SpreadsheetPreview } from "./spreadsheet-preview";
import { Button } from "../../shared/button";
import { Table, Td, Th, Tr } from "../../table";
import { ConfirmImportDialog } from "../import-preview/confirm-import-dialog";
import { NewEntitiesNotice } from "../import-preview/new-entities-notice";

// ---------------------------------------------------------------------------
// Preview Display (shown after CSV analysis, before apply)
// ---------------------------------------------------------------------------

/**
 * Displays the server-generated bulk-update preview and handles the apply confirmation.
 * Shows summary statistics, validation warnings, unrecognized columns, new entity warnings,
 * failed rows, a spreadsheet-style change grid, and the "I AGREE" confirmation dialog.
 */
// react-doctor:no-giant-component — deferred for follow-up refactor
export function PreviewDisplay({
  preview,
  formRef,
  applyFetcher,
  isApplyLoading,
  selectedFile,
  onReanalyze,
  isReanalyzing,
  onReset,
}: {
  preview: UpdatePreview;
  formRef: React.RefObject<HTMLFormElement | null>;
  applyFetcher: ReturnType<typeof useFetcherWithReset<typeof action>>;
  isApplyLoading: boolean;
  selectedFile: File | null;
  onReanalyze: () => void;
  isReanalyzing: boolean;
  onReset: () => void;
}) {
  const totalChanges = preview.totalFieldChanges;
  /**
   * Assets that have at least one change the apply layer will actually write.
   * An asset whose every change is warning-marked (e.g. a multi-location
   * asset whose only diff is `location`) is skipped entirely at apply time,
   * so counting it as "to update" — or offering an Apply button for it —
   * promises a write that never happens.
   */
  const assetsWithApplicableChanges = preview.assetsToUpdate.filter((asset) =>
    asset.changes.some((c) => !c.warning)
  );
  const totalAssets = assetsWithApplicableChanges.length;
  const hasNewEntities =
    preview.newEntities.categories.length > 0 ||
    preview.newEntities.locations.length > 0 ||
    preview.newEntities.tags.length > 0;

  /** Human summary of what will be created, used in the confirm dialog. */
  const newEntitiesSummary = [
    preview.newEntities.categories.length > 0 &&
      `${preview.newEntities.categories.length} new categor${
        preview.newEntities.categories.length !== 1 ? "ies" : "y"
      }`,
    preview.newEntities.locations.length > 0 &&
      `${preview.newEntities.locations.length} new location${
        preview.newEntities.locations.length !== 1 ? "s" : ""
      }`,
    preview.newEntities.tags.length > 0 &&
      `${preview.newEntities.tags.length} new tag${
        preview.newEntities.tags.length !== 1 ? "s" : ""
      }`,
  ]
    .filter(Boolean)
    .join(", ");

  // Collect all field-level validation warnings
  const allWarnings = preview.assetsToUpdate.flatMap((asset) =>
    asset.changes
      .filter((c) => c.warning)
      .map((c) => ({
        assetTitle: asset.title,
        assetId: asset.id,
        field: c.field,
        value: c.newValue,
        warning: c.warning!,
      }))
  );
  const hasWarnings = allWarnings.length > 0;

  /** Submits the apply intent with the phrase the user typed in the dialog. */
  function submitApply(confirmation: string) {
    if (!formRef.current || !selectedFile) return;
    const fd = new FormData(formRef.current);
    fd.set("intent", "apply-update");
    fd.set("confirmation", confirmation);
    void applyFetcher.submit(fd, {
      method: "post",
      encType: "multipart/form-data",
    });
  }

  return (
    <div className="mt-4 w-full">
      {/* Summary section — always first */}
      <div className="mb-4 rounded-md border bg-gray-50 p-4">
        <h4 className="mb-3 text-base font-semibold">分析汇总</h4>
        <div className="flex flex-wrap gap-3">
          <SummaryPill count={totalAssets} label="待更新" color="blue" />
          <SummaryPill
            count={preview.skippedAssets.length}
            label="无变化"
            color="gray"
          />
          <SummaryPill
            count={preview.failedRows.length}
            label="失败"
            color="red"
          />
        </div>

        {/* Reassurance message */}
        {preview.totalUnchangedFields > 0 && (
          <p className="mt-3 text-sm text-gray-500">
            {preview.totalUnchangedFields} 个字段、共{" "}
            {preview.assetsToUpdate.length + preview.skippedAssets.length}{" "}
            台设备保持不变。
          </p>
        )}
      </div>

      {/* Validation warnings — format issues that will cause failures */}
      {hasWarnings && (
        <div className="mb-4 rounded-md border border-red-200 bg-red-50 p-4">
          <p className="mb-2 font-medium text-red-800">
            {allWarnings.length} 个值需要在应用前修正
          </p>
          <div className="max-h-[200px] overflow-y-auto">
            <Table className="[&_td]:px-2 [&_td]:py-1.5 [&_th]:px-2 [&_th]:py-1.5">
              <thead className="sticky top-0 bg-red-50">
                <Tr>
                  <Th>设备</Th>
                  <Th>字段</Th>
                  <Th>问题</Th>
                </Tr>
              </thead>
              <tbody>
                {allWarnings.map((w) => (
                  // Composite key: one asset can have multiple warnings across
                  // different fields, so `assetId + field` uniquely identifies
                  // the row.
                  <Tr key={`${w.assetId}:${w.field}`}>
                    <Td className="font-medium">{w.assetTitle}</Td>
                    <Td>{w.field}</Td>
                    <Td className="text-red-600">{w.warning}</Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          </div>
          <p className="mt-2 text-sm text-red-700">
            请在 CSV
            中修正这些值后重新上传，或仍然应用；无效值所在行会部分更新，有效字段仍会保存。
          </p>
        </div>
      )}

      {/* Unrecognized columns — headers that don't match any Shelf field or
          custom field in this workspace. Genuinely-unknown-only by
          construction (see analyzeUpdateHeaders): a recognized-but-not-
          updatable field like Status or Kit lands in `ignoredColumns`
          below instead, so the custom-field suggestion here never fires
          for a core field like Title or Category. */}
      {preview.unrecognizedColumns.length > 0 && (
        <div className="mb-4 rounded-md border border-blue-200 bg-blue-50 p-4">
          <p className="mb-1 font-medium text-blue-800">
            已跳过 {preview.unrecognizedColumns.length}{" "}
            个无法匹配工作空间字段的列
          </p>
          <div className="mb-2 flex flex-wrap gap-1.5">
            {preview.unrecognizedColumns.map((col) => (
              // `col` (the raw header) is the key — stable/unique even
              // though the DISPLAYED label is parsed down to just the
              // field name for a `cf:<Name>,type:<TYPE>` header (see
              // formatUnrecognizedColumnLabel).
              <span
                key={col}
                className="rounded-full bg-blue-100 px-2.5 py-0.5 text-xs font-medium text-blue-700"
              >
                {formatUnrecognizedColumnLabel(col)}
              </span>
            ))}
          </div>
          <p className="text-sm text-blue-700">
            请检查列标题是否拼写错误。如果这些列用于保存自定义数据，请先创建对应的
            <Button variant="link" to="/settings/custom-fields" target="_blank">
              自定义字段
            </Button>
            ，再返回重新分析。
          </p>
          <Button
            type="button"
            variant="secondary"
            className="mt-2"
            onClick={onReanalyze}
            disabled={isReanalyzing}
          >
            {isReanalyzing ? "重新分析中…" : "重新分析文件"}
          </Button>
        </div>
      )}

      {/* Known but unsupported columns — a mixed bucket by construction (see
          analyzeUpdateHeaders): recognized-but-read-only core fields
          (Status, Kit, Custody, …), fields not supported for bulk update at
          all (Tracking method, QR ID, barcodes, long-text custom fields),
          and a duplicate identifier column (e.g. "ID" when "Asset ID" is
          also present). Framed as "recognized but not written" rather than
          an error — the file is fine, these columns just aren't touched by
          this tool for varying reasons. */}
      {preview.ignoredColumns.length > 0 && (
        <details className="mb-4">
          <summary className="cursor-pointer text-sm text-gray-500">
            文件中还有 {preview.ignoredColumns.length} 列可被 Shelf
            识别，但不会通过批量导入更新（点击查看）
          </summary>
          <p className="mt-1 text-xs text-gray-500">
            {preview.ignoredColumns.join("、")}：Shelf
            能识别这些列，但不会在此写入——状态、套件、保管关系等有独立流程；跟踪方式、二维码
            ID、条码和长文本自定义字段尚不支持批量更新；重复的标识列不会使用。文件中的修改会保留，但不会应用。
          </p>
        </details>
      )}

      {/* New entity creation warning */}
      <NewEntitiesNotice
        entities={[
          { label: "新分类", names: preview.newEntities.categories },
          { label: "新位置", names: preview.newEntities.locations },
          { label: "新标签", names: preview.newEntities.tags },
        ]}
      />

      {/* Failed rows */}
      {preview.failedRows.length > 0 && (
        <div className="mb-4">
          <h4 className="mb-2 text-red-600">
            失败行（{preview.failedRows.length}）
          </h4>
          <div className="max-h-[200px] overflow-y-auto rounded-md border border-red-200">
            <Table className="[&_td]:px-2 [&_td]:py-1.5 [&_th]:px-2 [&_th]:py-1.5">
              <thead className="sticky top-0 bg-red-50">
                <Tr>
                  <Th>行</Th>
                  <Th>ID</Th>
                  <Th>原因</Th>
                </Tr>
              </thead>
              <tbody>
                {preview.failedRows.map((row) => (
                  // `rowNumber` is the 1-based CSV line number and is unique
                  // per row in the uploaded file.
                  <Tr key={row.rowNumber}>
                    <Td>{row.rowNumber}</Td>
                    <Td className="font-mono text-xs">{row.id || "(empty)"}</Td>
                    <Td className="text-red-600">{row.reason}</Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          </div>
        </div>
      )}

      {/* Spreadsheet-style change grid */}
      {preview.assetsToUpdate.length > 0 && (
        <div>
          <SpreadsheetPreview
            assets={preview.assetsToUpdate}
            columns={preview.updatableColumns}
            displayLimit={PREVIEW_DISPLAY_LIMIT}
            totalChanges={totalChanges}
          />
        </div>
      )}

      {/* Skipped assets (collapsible) */}
      {preview.skippedAssets.length > 0 && (
        <details className="mb-4">
          <summary className="cursor-pointer text-sm text-gray-500">
            {preview.skippedAssets.length} 台设备无变化（点击展开）
          </summary>
          <div className="mt-2 max-h-[200px] overflow-y-auto rounded-md border">
            <Table className="[&_td]:px-2 [&_td]:py-1.5 [&_th]:px-2 [&_th]:py-1.5">
              <thead className="sticky top-0 bg-gray-50">
                <Tr>
                  <Th>设备</Th>
                  <Th>原因</Th>
                </Tr>
              </thead>
              <tbody>
                {preview.skippedAssets.map((asset) => (
                  // Asset `id` here is the CSV sequential identifier
                  // (e.g. "SAM-0022"), unique within the uploaded file.
                  <Tr key={asset.id}>
                    <Td>{asset.title}</Td>
                    <Td className="text-gray-500">{asset.reason}</Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          </div>
        </details>
      )}

      {/* Apply confirmation. The Apply button is hidden when every proposed
          change is warning-marked (the apply layer would write nothing), but
          "重新开始" stays reachable in that case. */}
      <div className="mt-2 flex items-center gap-3">
        {totalAssets > 0 && (
          <ConfirmImportDialog
            triggerLabel={`Apply ${totalChanges} change${
              totalChanges !== 1 ? "s" : ""
            } to ${totalAssets} asset${totalAssets !== 1 ? "s" : ""}`}
            title="Confirm bulk update"
            description={
              <>
                You are about to apply{" "}
                <strong>
                  {totalChanges} change
                  {totalChanges !== 1 ? "s" : ""}
                </strong>{" "}
                across <strong>{totalAssets}</strong> asset
                {totalAssets !== 1 ? "s" : ""}. This action cannot be undone.
                Empty cells will clear existing values where applicable.
                {hasNewEntities && (
                  <span className="mt-2 block text-amber-600">
                    这还会创建 {newEntitiesSummary}。
                  </span>
                )}
              </>
            }
            confirmLabel={
              isApplyLoading ? "正在应用…" : `应用 ${totalChanges} 项变更`
            }
            isSubmitting={isApplyLoading}
            onConfirm={submitApply}
            error={
              applyFetcher.data?.error
                ? {
                    message:
                      applyFetcher.data.error.message || "应用变更时出错。",
                  }
                : null
            }
          />
        )}
        <Button type="button" variant="secondary" onClick={onReset}>
          重新开始
        </Button>
      </div>

      {totalAssets === 0 && (
        <p className="mt-4 text-gray-500">
          {preview.assetsToUpdate.length > 0
            ? "没有可应用的内容——所有变更都需要先修正。请修正 CSV 中标记的值后重新上传。"
            : "未检测到变化。所有设备均为最新，或所有行都未通过校验。"}
        </p>
      )}
    </div>
  );
}
