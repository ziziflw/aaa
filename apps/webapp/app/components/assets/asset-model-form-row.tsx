/**
 * 设备型号 FormRow
 *
 * The 设备型号 selector row used by `AssetForm` (`./form.tsx`).
 * Extracted into its own component because the parent form is already
 * very large and the model selector is the kind of self-contained
 * field that benefits from a dedicated file — keeps the form's render
 * graph readable and gives reviewers a smaller diff to scan.
 *
 * Behaviour:
 * - In bulk-create mode the row is rendered as the FIRST field (Asset
 *   Model drives the inheritance defaults — category, valuation) and
 *   is required.
 * - In single-create mode the row sits in its historical position
 *   between Description and Category and stays optional.
 * - Always hidden for QUANTITY_TRACKED assets — models are an
 *   INDIVIDUAL-only concept (also enforced server-side in
 *   `createAsset` / `updateAsset`).
 *
 * The actual visibility gate (`!isQtyTracked`) is owned by the parent
 * so this component stays a pure render leaf.
 *
 * @see {@link file://./form.tsx} consumer
 */
import { useInlineCreatePermissions } from "~/hooks/use-inline-create-permissions";
import { translateValidationMessage } from "~/utils/translate-validation-message";
import type { FormAssetModel } from "./picked-asset-model";
import { formModelFromPickerItem } from "./picked-asset-model";
import DynamicSelect from "../dynamic-select/dynamic-select";
import FormRow from "../forms/form-row";
import InlineEntityCreationDialog from "../inline-entity-creation-dialog/inline-entity-creation-dialog";
import { Button } from "../shared/button";

export type AssetModelFormRowProps = {
  disabled: boolean;
  /** When `true`, the row label gets the required-`*` indicator. */
  required: boolean;
  /** Pre-selects an asset model on first render (uncontrolled after). */
  assetModelId?: string | null;
  /**
   * Fired when the user picks (or clears) a model. The parent uses
   * this to show the model's `defaultCategoryId` in an empty Category
   * selector. See `handleAssetModelChange` in `form.tsx`. `picked` is the
   * picked model's row with its defaults, also for a model found by search.
   */
  onChange: (modelId: string | undefined, picked?: FormAssetModel) => void;
  /**
   * Inline error rendered below the selector (red text). Used by the
   * bulk-create client-side guard in `form.tsx` to surface "please
   * select a model" when the user submits without picking one.
   */
  error?: string;
};

export function AssetModelFormRow({
  disabled,
  required,
  assetModelId,
  onChange,
  error,
}: AssetModelFormRowProps) {
  /** "Create" shortcuts show only to members who may create asset models. */
  const canCreateAssetModel = useInlineCreatePermissions().assetModel;

  return (
    <FormRow
      rowLabel="设备型号"
      required={required}
      subHeading={
        <p>
          可将设备归入型号，便于分组管理。设备加入型号后，型号的默认值会填充其空字段。{" "}
          {canCreateAssetModel ? (
            <Button
              to="/settings/asset-models/new"
              variant="link-gray"
              className="text-gray-600 underline"
              target="_blank"
            >
              创建设备型号
            </Button>
          ) : null}
        </p>
      }
      className="border-b-0 pb-[10px]"
    >
      <div className="w-full">
        <DynamicSelect
          disabled={disabled}
          defaultValue={assetModelId ?? undefined}
          fieldName="assetModelId"
          // `withDefaults`: search results carry each model's defaults, so a
          // model found by search pre-fills like one from the loader's page.
          model={{ name: "assetModel", queryKey: "name", withDefaults: "true" }}
          triggerWrapperClassName="flex flex-col !gap-0 justify-start items-start [&_.inner-label]:w-full [&_.inner-label]:text-left "
          placeholder="选择设备型号"
          contentLabel="设备型号"
          label="设备型号"
          hideLabel
          initialDataKey="assetModels"
          countKey="totalAssetModels"
          closeOnSelect
          selectionMode="set"
          allowClear={true}
          onChange={(modelId, item) =>
            onChange(modelId, item ? formModelFromPickerItem(item) : undefined)
          }
          extraContent={({ onItemCreated, closePopover }) => (
            <InlineEntityCreationDialog
              title="创建设备型号"
              type="assetModel"
              buttonLabel="创建设备型号"
              onCreated={(created) => {
                if (created?.type !== "assetModel") return;
                const model = created.entity;
                onItemCreated({
                  id: model.id,
                  name: model.name,
                  metadata: { ...model },
                });
                closePopover();
              }}
            />
          )}
        />
        {error ? (
          <p className="mt-1 text-sm text-error-500">
            {translateValidationMessage(error)}
          </p>
        ) : null}
      </div>
    </FormRow>
  );
}
