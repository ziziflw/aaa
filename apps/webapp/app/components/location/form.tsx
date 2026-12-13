import { useEffect } from "react";
import type { Location } from "@prisma/client";
import { useAtom, useAtomValue } from "jotai";
import { useActionData } from "react-router";
import { useZorm } from "react-zorm";
import { z } from "zod";
import { updateDynamicTitleAtom } from "~/atoms/dynamic-title-atom";
import { fileErrorAtom, defaultValidateFileAtom } from "~/atoms/file";
import { useAutoFocus } from "~/hooks/use-auto-focus";
import { useDisabled } from "~/hooks/use-disabled";
import { useDiscardRemount } from "~/hooks/use-discard-remount";
import useFetcherWithReset from "~/hooks/use-fetcher-with-reset";
import { useTrackedFormRef } from "~/hooks/use-unsaved-changes";
import type { action as editLocationAction } from "~/routes/_layout+/locations.$locationId_.edit";
import type { action as newLocationAction } from "~/routes/_layout+/locations.new";
import { ACCEPT_SUPPORTED_IMAGES } from "~/utils/constants";
import { tw } from "~/utils/tw";
import { zodFieldIsRequired } from "~/utils/zod";
import { LocationImageField } from "./location-image-field";
import { LocationSelect } from "./location-select";
import { Form } from "../custom-form";
import FormRow from "../forms/form-row";
import Input from "../forms/input";
import { RefererRedirectInput } from "../forms/referer-redirect-input";
import { UnsavedChangesGuard } from "../forms/unsaved-changes-bar";
import { AbsolutePositionedHeaderActions } from "../layout/header/absolute-positioned-header-actions";
import { Button } from "../shared/button";
import { ButtonGroup } from "../shared/button-group";
import { Card } from "../shared/card";
import { Spinner } from "../shared/spinner";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "../shared/tooltip";
import When from "../when/when";

export const NewLocationFormSchema = z.object({
  name: z.string().min(2, "Name is required"),
  description: z.string(),
  address: z.string(),
  parentId: z
    .string()
    .optional()
    .transform((value) => (value ? value : null)),
  addAnother: z
    .string()
    .optional()
    .transform((val) => val === "true"),
  preventRedirect: z.string().optional(),
  redirectTo: z.string().optional(),
});

type NewLocationPayload = Pick<Location, "id" | "name"> & {
  imageUrl?: string | null;
  thumbnailUrl?: string | null;
  parentId?: Location["parentId"];
};

interface Props {
  className?: string;
  name?: Location["name"];
  address?: Location["address"];
  description?: Location["description"];
  /** Saved image of the location being edited, shown next to the file input. */
  imageUrl?: Location["imageUrl"];
  /** Saved thumbnail of the location being edited. */
  thumbnailUrl?: Location["thumbnailUrl"];
  apiUrl?: string;
  /** Callback function to handle cancel action when form is used inline (e.g., in a dialog). When provided, Cancel button will call this instead of navigating. */
  onCancel?: () => void;
  /** Callback function triggered on successful location creation/update */
  onSuccess?: (data?: { location?: NewLocationPayload }) => void;
  parentId?: Location["parentId"];
  referer?: string | null;
  excludeLocationId?: Location["id"];
  /** 新增页使用，把顶部操作按钮放进卡片内，避免覆盖表单内容。 */
  headerActionsInline?: boolean;
}

/**
 * Create and edit form for locations. Renders as a full page, or compact
 * inside a dialog when `onSuccess` is passed (inline creation).
 *
 * The full-page form shows the unsaved-changes bar and remounts on Discard
 * (see `useDiscardRemount`). The inline dialog is never tracked.
 *
 * @param props - See {@link Props}; image props show the saved image when editing
 */
export function LocationForm(props: Props) {
  const { key, discard, discarded } = useDiscardRemount();
  // why: the inline dialog (onSuccess) sits inside another form's page, so
  // it is never tracked and never remounted from here
  if (typeof props.onSuccess === "function") {
    return <LocationFormInner {...props} />;
  }
  return (
    <LocationFormInner
      key={key}
      {...props}
      onDiscard={discard}
      autoFocusName={!discarded}
    />
  );
}

// react-doctor:no-giant-component — deferred for follow-up refactor
const LocationFormInner = ({
  className,
  name,
  address,
  description,
  imageUrl,
  thumbnailUrl,
  apiUrl,
  onSuccess,
  parentId,
  referer,
  excludeLocationId,
  onCancel,
  onDiscard,
  autoFocusName = true,
  headerActionsInline = false,
}: Props & {
  /** Resets the form to the loaded values (remounts it). Page form only. */
  onDiscard?: () => void;
  /** Focus the Name field on mount; false after a Discard. */
  autoFocusName?: boolean;
}) => {
  const zo = useZorm("NewQuestionWizardScreen", NewLocationFormSchema);

  /** The form element, shared by Zorm and the unsaved-changes tracking. */
  const { formRef, setFormRef } = useTrackedFormRef(zo.ref);
  const fetcher = useFetcherWithReset<{
    success?: boolean;
    location?: NewLocationPayload;
    error?: { message?: string; additionalData?: { field?: string } };
    errors?: Record<string, { message?: string }>;
  }>();
  const fetcherData = fetcher.data;
  const hasOnSuccessFunc = typeof onSuccess === "function";
  const disabled = useDisabled(hasOnSuccessFunc ? fetcher : undefined);

  const actionData = useActionData<
    typeof newLocationAction | typeof editLocationAction
  >();
  const fileError = useAtomValue(fileErrorAtom);
  const [, validateFile] = useAtom(defaultValidateFileAtom);
  const [, updateName] = useAtom(updateDynamicTitleAtom);

  // Focus the name input on mount. Replaces `autoFocus` to satisfy
  // jsx-a11y/no-autofocus. When the form is rendered inside a dialog,
  // the dialog's `data-dialog-initial-focus` handler typically wins;
  // otherwise this provides the intentional initial focus.
  const nameInputRef = useAutoFocus<HTMLInputElement>({
    when: autoFocusName,
  });

  useEffect(() => {
    if (!hasOnSuccessFunc) return;

    if (fetcherData?.success) {
      onSuccess(fetcherData);
      fetcher.reset();
    }
  }, [fetcher, fetcherData, hasOnSuccessFunc, onSuccess]);

  const imageError =
    (hasOnSuccessFunc
      ? fetcherData?.errors?.image?.message ??
        (fetcherData?.error?.additionalData?.field === "image"
          ? fetcherData?.error?.message
          : undefined)
      : undefined) ??
    (actionData as any)?.errors?.image?.message ??
    ((actionData as any)?.error?.additionalData?.field === "image"
      ? (actionData as any)?.error?.message
      : undefined) ??
    fileError;

  const nameError =
    (hasOnSuccessFunc
      ? fetcherData?.error?.message || fetcherData?.errors?.name?.message
      : (actionData as any)?.error?.message ||
        (actionData as any)?.errors?.name?.message) ||
    zo.errors.name()?.message;

  const FormComponent = hasOnSuccessFunc ? fetcher.Form : Form;

  return (
    <Card
      className={tw(
        "w-full max-w-full md:w-min",
        hasOnSuccessFunc ? "border-none  shadow-none" : "",
        className
      )}
    >
      {onDiscard && !hasOnSuccessFunc ? (
        <UnsavedChangesGuard
          formRef={formRef}
          actionData={actionData}
          onDiscard={onDiscard}
        />
      ) : null}
      <FormComponent
        ref={setFormRef}
        method="post"
        className="flex w-full max-w-full flex-col gap-2"
        encType="multipart/form-data"
        action={apiUrl}
      >
        <RefererRedirectInput
          fieldName={zo.fields.redirectTo()}
          referer={referer}
        />

        {hasOnSuccessFunc ? null : headerActionsInline ? (
          <div className="flex justify-end gap-2 pb-3">
            <Actions
              disabled={disabled}
              referer={referer}
              onCancel={onCancel}
            />
          </div>
        ) : (
          <AbsolutePositionedHeaderActions className="hidden md:flex">
            <Actions
              disabled={disabled}
              referer={referer}
              onCancel={onCancel}
            />
          </AbsolutePositionedHeaderActions>
        )}

        <When
          truthy={hasOnSuccessFunc}
          fallback={
            <FormRow
              rowLabel={"名称"}
              className="border-b-0 pb-[10px] pt-0"
              required={zodFieldIsRequired(NewLocationFormSchema.shape.name)}
            >
              <Input
                ref={nameInputRef}
                label="Name"
                hideLabel
                name={zo.fields.name()}
                disabled={disabled}
                error={nameError}
                data-dialog-initial-focus
                onChange={hasOnSuccessFunc ? undefined : updateName}
                className="w-full"
                defaultValue={name || undefined}
                placeholder="库房"
                required={zodFieldIsRequired(NewLocationFormSchema.shape.name)}
              />
            </FormRow>
          }
        >
          <Input
            ref={nameInputRef}
            label="Name"
            hideLabel
            name={zo.fields.name()}
            disabled={disabled}
            error={nameError}
            data-dialog-initial-focus
            onChange={hasOnSuccessFunc ? undefined : updateName}
            className="w-full"
            defaultValue={name || undefined}
            placeholder="库房"
            required={zodFieldIsRequired(NewLocationFormSchema.shape.name)}
          />
        </When>

        <FormRow
          rowLabel={"父级位置"}
          subHeading={<p>可选。将该位置嵌套在现有位置下，以形成层级路径。</p>}
        >
          <div className="mb-2 block lg:hidden">
            <div className="text-sm font-medium text-gray-700">父级位置</div>
            <p className="text-xs text-gray-600">
              可选。将该位置嵌套在现有位置下，以形成层级路径。
            </p>
          </div>
          <LocationSelect
            isBulk={false}
            className="w-full max-w-full"
            popoverZIndexClassName={hasOnSuccessFunc ? "z-[10000]" : undefined}
            hideExtraContent={hasOnSuccessFunc}
            fieldName={zo.fields.parentId()}
            placeholder="无父级"
            defaultValue={parentId ?? undefined}
            hideCurrentLocationInput
            excludeIds={excludeLocationId ? [excludeLocationId] : undefined}
          />
        </FormRow>

        <When
          truthy={hasOnSuccessFunc}
          fallback={
            <FormRow rowLabel={"主图"}>
              <LocationImageField
                imageUrl={imageUrl}
                thumbnailUrl={thumbnailUrl}
                error={imageError}
                disabled={disabled}
              />
            </FormRow>
          }
        >
          <Input
            disabled={disabled}
            accept={ACCEPT_SUPPORTED_IMAGES}
            name="image"
            type="file"
            onChange={validateFile}
            label={"主图"}
            error={imageError}
            className="mt-2"
            inputClassName="border-0 shadow-none p-0 rounded-none"
          />
          <p className="hidden lg:block">
            支持 PNG、JPG、JPEG、WebP（最大 4MB）
          </p>
        </When>

        <When
          truthy={hasOnSuccessFunc}
          fallback={
            <FormRow
              rowLabel={"地址"}
              subHeading={
                <p>
                  会根据地址设置位置坐标。请填写准确地址，以便地图定位尽量精确。
                </p>
              }
              className="pt-[10px]"
              required={zodFieldIsRequired(NewLocationFormSchema.shape.address)}
            >
              <Input
                label="地址"
                hideLabel
                name={zo.fields.address()}
                disabled={disabled}
                error={zo.errors.address()?.message}
                className="w-full"
                defaultValue={address || undefined}
                required={zodFieldIsRequired(
                  NewLocationFormSchema.shape.address
                )}
              />
            </FormRow>
          }
        >
          <Input
            label="地址"
            name={zo.fields.address()}
            disabled={disabled}
            error={zo.errors.address()?.message}
            className="w-full"
            defaultValue={address || undefined}
            required={zodFieldIsRequired(NewLocationFormSchema.shape.address)}
          />
        </When>

        <When
          truthy={hasOnSuccessFunc}
          fallback={
            <FormRow
              rowLabel="描述"
              subHeading={
                <p>
                  这是位置的初始描述，将显示在位置页面，之后可随时修改。
                </p>
              }
              required={zodFieldIsRequired(
                NewLocationFormSchema.shape.description
              )}
            >
              <Input
                inputType="textarea"
                label="描述"
                hideLabel
                name={zo.fields.description()}
                defaultValue={description || ""}
                placeholder="填写该位置的描述。"
                disabled={disabled}
                data-test-id="locationDescription"
                className="w-full"
                required={zodFieldIsRequired(
                  NewLocationFormSchema.shape.description
                )}
              />
            </FormRow>
          }
        >
          <Input
            inputType="textarea"
            label="描述"
            name={zo.fields.description()}
            defaultValue={description || ""}
            placeholder="填写该位置的描述。"
            disabled={disabled}
            data-test-id="locationDescription"
            className="w-full"
            required={zodFieldIsRequired(
              NewLocationFormSchema.shape.description
            )}
          />
        </When>

        {hasOnSuccessFunc ? (
          <input type="hidden" name="preventRedirect" value="true" />
        ) : null}

        <FormRow className="border-y-0 py-2" rowLabel="">
          <div className="ml-auto">
            <Button type="submit" disabled={disabled}>
              {disabled ? <Spinner /> : "保存"}
            </Button>
          </div>
        </FormRow>
      </FormComponent>
    </Card>
  );
};

const Actions = ({
  disabled,
  referer,
  onCancel,
}: {
  disabled: boolean;
  referer?: string | null;
  onCancel?: () => void;
}) => (
  <>
    <ButtonGroup>
      {/* When onCancel is provided (inline mode), use onClick instead of navigation */}
      {onCancel ? (
        <Button
          type="button"
          onClick={onCancel}
          variant="secondary"
          disabled={disabled}
        >
          取消
        </Button>
      ) : (
        <Button to={referer ?? ".."} variant="secondary" disabled={disabled}>
          取消
        </Button>
      )}
      <AddAnother disabled={disabled} />
    </ButtonGroup>

    <Button type="submit" disabled={disabled}>
      保存
    </Button>
  </>
);

const AddAnother = ({ disabled }: { disabled: boolean }) => (
  <TooltipProvider delayDuration={100}>
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="submit"
          variant="secondary"
          disabled={disabled}
          name="addAnother"
          value="true"
        >
          再添加一个
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">
        <p className="text-sm">保存该位置并继续添加</p>
      </TooltipContent>
    </Tooltip>
  </TooltipProvider>
);
