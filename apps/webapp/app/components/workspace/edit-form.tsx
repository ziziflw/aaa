import { useCallback, useEffect, useRef, useState } from "react";
import {
  type Organization,
  type Currency,
  OrganizationType,
  type QrIdDisplayPreference,
} from "@prisma/client";
import { useAtom, useAtomValue } from "jotai";
import { useFetcher, useLoaderData, useLocation } from "react-router";
import { useZorm } from "react-zorm";
import { z } from "zod";
import { updateDynamicTitleAtom } from "~/atoms/dynamic-title-atom";
import { fileErrorAtom } from "~/atoms/file";
import { QR_FEATURES_ENABLED } from "~/config/features";
import { useAutoFocus } from "~/hooks/use-auto-focus";
import { useDisabled } from "~/hooks/use-disabled";
import { useRoleAccess } from "~/hooks/use-role-access";
import type { loader } from "~/routes/_layout+/account-details.workspace.$workspaceId.edit";
import { getValidationErrors } from "~/utils/http";
import type { DataOrErrorResponse } from "~/utils/http.server";
import { GENERAL_SETTINGS_ANCHORS } from "~/utils/settings-card-anchors";
import { SSO_GROUP_ROLE, type SsoGroupField } from "~/utils/sso-group-roles";
import { tw } from "~/utils/tw";
import { zodFieldIsRequired } from "~/utils/zod";
import CurrencySelector from "./currency-selector";
import { ManagersCanEditAssetsForm } from "./managers-can-edit-assets-form";
import QrIdDisplayPreferenceSelector from "./qr-id-display-preference-selector";
import { WorkspaceLogoField } from "./workspace-logo-field";
import FormRow from "../forms/form-row";
import { InnerLabel } from "../forms/inner-label";
import Input from "../forms/input";
import { Switch } from "../forms/switch";
import { Button } from "../shared/button";
import { Card, CardTitle } from "../shared/card";
import { DateS } from "../shared/date";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../shared/modal";
import { Spinner } from "../shared/spinner";

export interface ScimTokenItem {
  id: string;
  label: string;
  lastUsedAt: string | null;
  createdAt: string;
}

/** Pass props of the values to be used as default for the form fields */
interface Props {
  name?: Organization["name"];
  currency?: Organization["currency"];
  qrIdDisplayPreference?: Organization["qrIdDisplayPreference"];
  className?: string;
  /**
   * Whether SCIM provisioning is enabled on this deployment (the `ENABLE_SCIM`
   * server flag, passed down through the route loader).
   *
   * Must arrive as a prop rather than being read from `~/config/shelf.config`:
   * `ENABLE_SCIM` is server-only and deliberately absent from `getBrowserEnv()`,
   * so a client-side config read would always be `false`.
   *
   * Only the workspace settings route supplies this, which is also what keeps
   * the SCIM section off the other route that renders this form.
   */
  scimEnabled?: boolean;
  scimTokens?: ScimTokenItem[];
  /**
   * Whether the Permissions card shows the owner-only Managers switch
   * (`managersCanEditAssets`). Only the workspace settings route supplies it:
   * its action saves the switch, and the switch judges ownership in the
   * selected workspace, which is the one that route edits.
   */
  showManagersSwitch?: boolean;
  hideAdvancedSettings?: boolean;
}

export const EditGeneralWorkspaceSettingsFormSchema = (
  personalOrg: boolean = false
) =>
  z.object({
    id: z.string(),
    name: personalOrg
      ? z.string().optional()
      : z.string().min(2, "名称不能少于 2 个字符"),
    logo: z.any().optional(),
    currency: z.custom<Currency>(),
    qrIdDisplayPreference: z.custom<QrIdDisplayPreference>(),
    showShelfBranding: z
      .union([z.literal("on"), z.literal("off"), z.undefined()])
      .transform((value) => {
        if (value === undefined) return undefined;
        return value === "on";
      })
      .optional(),
    showQrCodesOnPdfs: z
      .union([z.literal("on"), z.literal("off"), z.undefined()])
      .transform((value) => {
        if (value === undefined) return undefined;
        return value === "on";
      })
      .optional(),
  });

export const WorkspaceEditForms = ({
  name,
  currency,
  qrIdDisplayPreference,
  className,
  scimEnabled,
  scimTokens,
  showManagersSwitch,
  hideAdvancedSettings,
}: Props) => (
  <div className={tw("flex flex-col gap-3", className)}>
    <WorkspaceGeneralEditForms
      name={name}
      currency={currency}
      qrIdDisplayPreference={qrIdDisplayPreference}
      hideAdvancedSettings={hideAdvancedSettings}
    />
    {hideAdvancedSettings ? null : (
      <WorkspacePermissionsEditForm showManagersSwitch={showManagersSwitch} />
    )}
    <WorkspaceSSOEditForm />
    <WorkspaceScimTokensSection
      scimEnabled={scimEnabled}
      scimTokens={scimTokens}
    />
  </div>
);

const WorkspaceGeneralEditForms = ({
  name,
  currency,
  qrIdDisplayPreference,
  className,
  hideAdvancedSettings,
}: Props) => {
  const { organization, isPersonalWorkspace, canHideShelfBranding } =
    useLoaderData<typeof loader>();

  // Focus the Name input on mount, except when the field is disabled
  // (personal workspaces cannot be renamed) or the page opened at a linked
  // card (/settings/general#permissions): keyboard focus belongs on that card
  // (`useSectionHashSync` moves it there, and so does the browser on a
  // native fragment load), and focusing the name would send Tab back to the
  // top. React Router's `location.hash` is the hash the page opened with;
  // the scroll-synced hash is written past the router, so it never flips this.
  const { hash } = useLocation();
  const nameInputRef = useAutoFocus<HTMLInputElement>({
    when: !isPersonalWorkspace && !hash,
  });

  const schema = EditGeneralWorkspaceSettingsFormSchema(isPersonalWorkspace);
  const zo = useZorm("NewQuestionWizardScreen", schema);
  const fetcher = useFetcher({ key: "general" });
  const disabled = useDisabled(fetcher);
  const fileError = useAtomValue(fileErrorAtom);
  const [, updateTitle] = useAtom(updateDynamicTitleAtom);

  const fetcherError = (
    fetcher.data as
      | {
          error?: {
            message: string;
            additionalData?: { field?: string };
          };
        }
      | undefined
  )?.error;

  const imageError =
    (fetcherError?.additionalData?.field === "image"
      ? fetcherError.message
      : undefined) ?? fileError;

  return (
    <fetcher.Form
      ref={zo.ref}
      method="post"
      className="flex  flex-col gap-2"
      encType="multipart/form-data"
    >
      <Card
        id={GENERAL_SETTINGS_ANCHORS.general}
        className={tw("my-0", className)}
      >
        <div className="mb-6">
          <CardTitle>常规</CardTitle>
          <p className="text-sm text-gray-600">管理工作空间的常规设置。</p>
        </div>
        <input type="hidden" value={organization.id} name="id" />

        <FormRow
          rowLabel={"名称"}
          className="border-b-0 pb-[10px] pt-0"
          required={zodFieldIsRequired(schema.shape.name)}
        >
          <Input
            ref={nameInputRef}
            label="名称"
            hideLabel
            name={zo.fields.name()}
            disabled={isPersonalWorkspace || disabled}
            error={zo.errors.name()?.message}
            onChange={updateTitle}
            className="w-full"
            defaultValue={name || undefined}
            placeholder=""
            required={!isPersonalWorkspace}
          />
        </FormRow>

        <FormRow rowLabel={"主图"} className="border-b-0">
          <WorkspaceLogoField
            imageId={organization.imageId}
            updatedAt={organization.updatedAt}
            error={imageError}
          />
        </FormRow>

        {hideAdvancedSettings ? null : (
          <>
            <div>
              <FormRow
                rowLabel={"货币"}
            className={"border-b-0"}
            subHeading="选择工作空间使用的货币，支持所有 ISO 4217 货币。"
          >
            <InnerLabel hideLg>货币</InnerLabel>
            <CurrencySelector
              defaultValue={currency || "USD"}
              name={zo.fields.currency()}
            />
          </FormRow>
        </div>

        <div>
          <FormRow
            rowLabel={"首选显示编码"}
            className={"border-b-0"}
            subHeading={
              <p>选择列表与文档中显示的编码；单个设备可在编辑页覆盖。</p>
            }
          >
            <InnerLabel hideLg>首选显示编码</InnerLabel>
            {QR_FEATURES_ENABLED ? (
              <QrIdDisplayPreferenceSelector
                name={zo.fields.qrIdDisplayPreference()}
                defaultValue={qrIdDisplayPreference || "QR_ID"}
                canUseBarcodes={organization.barcodesEnabled}
              />
            ) : null}
          </FormRow>
        </div>

        <FormRow
          rowLabel={"标签品牌"}
          className={"border-b-0"}
          subHeading={
            canHideShelfBranding ? (
              <p>控制二维码与条码标签是否显示“Powered by Shelf.nu”。</p>
            ) : (
              <p>
                这是高级功能。
                <Button
                  variant="link"
                  className="inline text-xs"
                  to="/account-details/subscription"
                >
                  升级方案
                </Button>
                后可隐藏标签上的 Shelf 品牌。
              </p>
            )
          }
        >
          <div className="flex items-center gap-3">
            <input
              type="hidden"
              name={zo.fields.showShelfBranding()}
              value="off"
            />
            <Switch
              id="showShelfBranding"
              name={zo.fields.showShelfBranding()}
              defaultChecked={organization.showShelfBranding ?? true}
              disabled={!canHideShelfBranding}
              aria-labelledby="showShelfBranding-label"
              aria-describedby="showShelfBranding-desc"
            />
            <div>
              <label
                id="showShelfBranding-label"
                htmlFor="showShelfBranding"
                className={tw(
                  "cursor-pointer text-[14px] font-medium",
                  canHideShelfBranding ? "text-gray-700" : "text-gray-400"
                )}
              >
                在标签上显示 Shelf 品牌
              </label>
              <p
                id="showShelfBranding-desc"
                className="text-[14px] text-gray-600"
              >
                控制下载的二维码和条码标签是否显示 Shelf 品牌。
              </p>
            </div>
          </div>
        </FormRow>

        <FormRow
          rowLabel={"PDF 中的编码图片"}
          className={"border-b-0"}
          subHeading={<p>控制预约文档与盘点回执是否打印设备编码图片。</p>}
        >
          <div className="flex items-center gap-3">
            <input
              type="hidden"
              name={zo.fields.showQrCodesOnPdfs()}
              value="off"
            />
            <Switch
              id="showQrCodesOnPdfs"
              name={zo.fields.showQrCodesOnPdfs()}
              defaultChecked={organization.showQrCodesOnPdfs ?? true}
              aria-labelledby="showQrCodesOnPdfs-label"
              aria-describedby="showQrCodesOnPdfs-desc"
            />
            <div>
              <label
                id="showQrCodesOnPdfs-label"
                htmlFor="showQrCodesOnPdfs"
                className="cursor-pointer text-[14px] font-medium text-gray-700"
              >
                在 PDF 上打印编码图片
              </label>
              <p
                id="showQrCodesOnPdfs-desc"
                className="text-[14px] text-gray-600"
              >
                打印与文字编码相同的二维码或条码图片。关闭后仍会打印文字编码，适合让用户直接扫描设备上的标签。
              </p>
            </div>
          </div>
        </FormRow>
          </>
        )}

        {hideAdvancedSettings ? (
          <>
            <input
              type="hidden"
              name={zo.fields.currency()}
              value={currency || "USD"}
            />
            <input
              type="hidden"
              name={zo.fields.qrIdDisplayPreference()}
              value={qrIdDisplayPreference || "QR_ID"}
            />
            <input
              type="hidden"
              name={zo.fields.showShelfBranding()}
              value={
                (organization.showShelfBranding ?? true) ? "on" : "off"
              }
            />
            <input
              type="hidden"
              name={zo.fields.showQrCodesOnPdfs()}
              value={(organization.showQrCodesOnPdfs ?? true) ? "on" : "off"}
            />
          </>
        ) : null}

        <div className="text-right">
          <Button
            type="submit"
            disabled={disabled}
            value="general"
            name="intent"
          >
            {disabled ? <Spinner /> : "保存"}
          </Button>
        </div>
      </Card>
    </fetcher.Form>
  );
};

export const EditWorkspacePermissionsSettingsFormSchema = () =>
  z.object({
    id: z.string(),
    selfServiceCanSeeCustody: z
      .string()
      .transform((val) => val === "on")
      .default("false"),
    selfServiceCanSeeBookings: z
      .string()
      .transform((value) => value === "on")
      .default("false"),
    baseUserCanSeeCustody: z
      .string()
      .transform((value) => value === "on")
      .default("false"),
    baseUserCanSeeBookings: z
      .string()
      .transform((value) => value === "on")
      .default("false"),
  });

const WorkspacePermissionsEditForm = ({
  className,
  showManagersSwitch,
}: Props) => {
  const { organization } = useLoaderData<typeof loader>();
  const fetcher = useFetcher({ key: "permissions" });
  const schema = EditWorkspacePermissionsSettingsFormSchema();
  const zo = useZorm("NewQuestionWizardScreen", schema);
  const disabled = useDisabled(fetcher);

  return organization.type === OrganizationType.TEAM ? (
    <Card
      id={GENERAL_SETTINGS_ANCHORS.permissions}
      className={tw("my-0 w-full", className)}
    >
      <div className="border-b pb-5">
        <CardTitle>权限</CardTitle>
        <p className="text-sm text-gray-600">
          调整设备管理员、自助用户和普通用户的具体权限。
        </p>
      </div>

      {/* Its own form and intent: saving the visibility switches below never
          submits it, so an Administrator cannot change it from there. */}
      {showManagersSwitch ? (
        <ManagersCanEditAssetsForm
          defaultChecked={organization.managersCanEditAssets}
        />
      ) : null}

      <fetcher.Form ref={zo.ref} method="post">
        <input type="hidden" value={organization.id} name="id" />

        <h4
          className={tw(
            "text-text-md",
            showManagersSwitch ? "border-t pt-5" : "mt-5"
          )}
        >
          自助用户
        </h4>
        <p className="text-sm text-gray-600">
          自助用户默认可自行预约、借出和归还设备，只能看到自己的预约与保管。
        </p>
        <FormRow
          rowLabel={`查看保管`}
          subHeading={
            <div>
              允许<b>自助用户</b>
              查看未分配给自己的设备和套件保管信息。默认只能查看自己保管的设备。
            </div>
          }
          className="border-b-0 pb-[10px]"
          required
        >
          <div className="flex flex-col items-center gap-2">
            <Switch
              name={zo.fields.selfServiceCanSeeCustody()}
              id="selfServiceCustody"
              disabled={disabled}
              defaultChecked={organization.selfServiceCanSeeCustody}
            />
            <label
              htmlFor={`selfServiceCustody`}
              className=" hidden text-gray-500"
            >
              Allow
            </label>
          </div>
        </FormRow>

        <FormRow
          rowLabel={`查看预约`}
          subHeading={
            <div>
              允许<b>自助用户</b>
              查看未分配给自己的预约。默认只能查看自己作为保管人的预约。
            </div>
          }
          className="border-b-0 pb-[10px]"
          required
        >
          <div className="flex flex-col items-center gap-2">
            <Switch
              name={zo.fields.selfServiceCanSeeBookings()}
              id="selfServiceBookings"
              disabled={disabled}
              defaultChecked={organization.selfServiceCanSeeBookings}
            />
            <label
              htmlFor={`selfServiceBookings`}
              className=" hidden text-gray-500"
            >
              Allow
            </label>
          </div>
        </FormRow>

        <h4 className="border-t pt-5 text-text-md">普通用户</h4>
        <p className="text-sm text-gray-600">
          普通用户默认通过预约申请设备，由管理员或设备管理员借出，只能看到自己的预约。
        </p>
        <FormRow
          rowLabel={`查看保管`}
          subHeading={
            <div>
              允许<b>普通用户</b>
              查看未分配给自己的设备和套件保管信息。默认只能查看自己保管的设备。
            </div>
          }
          className="border-b-0 pb-[10px]"
          required
        >
          <div className="flex flex-col items-center gap-2">
            <Switch
              name={zo.fields.baseUserCanSeeCustody()}
              id="baseUserCustody"
              disabled={disabled}
              defaultChecked={organization.baseUserCanSeeCustody}
            />
            <label
              htmlFor={`baseUserCustody`}
              className=" hidden text-gray-500"
            >
              Allow
            </label>
          </div>
        </FormRow>

        <FormRow
          rowLabel={`查看预约`}
          subHeading={
            <div>
              允许<b>普通用户</b>
              查看未分配给自己的预约。默认只能查看自己作为保管人的预约。
            </div>
          }
          className="border-b-0 pb-[10px]"
          required
        >
          <div className="flex flex-col items-center gap-2">
            <Switch
              name={zo.fields.baseUserCanSeeBookings()}
              id="baseUserBookings"
              disabled={disabled}
              defaultChecked={organization.baseUserCanSeeBookings}
            />
            <label
              htmlFor={`baseUserBookings`}
              className=" hidden text-gray-500"
            >
              Allow
            </label>
          </div>
        </FormRow>

        <div className="text-right">
          <Button
            type="submit"
            disabled={disabled}
            name="intent"
            value="permissions"
          >
            {disabled ? <Spinner /> : "保存"}
          </Button>
        </div>
      </fetcher.Form>
    </Card>
  ) : null;
};

/**
 * Schema for the workspace SSO settings form.
 *
 * Group mappings are intentionally individually optional: a workspace only
 * needs to map the roles it actually uses. The auth-side role resolver
 * (`getRoleFromGroupId`) and SSO user provisioning evaluate each mapped group
 * independently, so a single mapping is enough for SSO to work.
 *
 * When SSO is enabled we still require **at least one** group to be mapped —
 * otherwise the configuration is a no-op that silently grants no access. That
 * cross-field rule is enforced via `superRefine` and surfaced on the first
 * (Administrator) field.
 *
 * @param sso - Whether SSO is enabled for the workspace. When false, all group
 *   fields are optional and the "at least one" rule is skipped.
 */
export const EditWorkspaceSSOSettingsFormSchema = (sso: boolean = false) =>
  z
    .object({
      id: z.string(),
      adminGroupId: z.string().optional(),
      managerGroupId: z.string().optional(),
      selfServiceGroupId: z.string().optional(),
      baseUserGroupId: z.string().optional(),
    })
    .superRefine((data, ctx) => {
      if (!sso) return;

      /* Every group-id column counts, so a workspace that maps only one role
         (whichever it is) passes. */
      const hasAtLeastOneGroup = (
        Object.keys(SSO_GROUP_ROLE) as SsoGroupField[]
      ).some((field) => {
        const value = data[field];
        return value != null && value.trim().length > 0;
      });

      if (!hasAtLeastOneGroup) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            "请至少将一个用户组映射到一个角色；只需映射实际使用的角色。",
          path: ["adminGroupId"],
        });
      }
    });

const WorkspaceSSOEditForm = ({ className }: Props) => {
  const { organization } = useLoaderData<typeof loader>();
  const { ownsWorkspace: isOwner } = useRoleAccess();
  const fetcher = useFetcher({ key: "sso" });
  const schema = EditWorkspaceSSOSettingsFormSchema(organization.enabledSso);
  const zo = useZorm("NewQuestionWizardScreen", schema);
  const disabled = useDisabled(fetcher);

  /**
   * Server-side validation errors, surfaced as a fallback in case client-side
   * validation is bypassed. The SSO form submits via a fetcher, so we read the
   * error off `fetcher.data` rather than `useActionData`.
   */
  const validationErrors = getValidationErrors<typeof schema>(
    (fetcher.data as DataOrErrorResponse | undefined)?.error
  );

  return isOwner && organization.enabledSso && organization.ssoDetails ? (
    <fetcher.Form ref={zo.ref} method="post" className="flex flex-col gap-2">
      <Card id={GENERAL_SETTINGS_ANCHORS.sso} className={tw("my-0", className)}>
        <div className=" border-b pb-5">
          <CardTitle as="h2">SSO 设置</CardTitle>
          <p>
            此工作空间已启用单点登录（SSO），你可以在此查看并配置相关设置。
          </p>
        </div>
        <input type="hidden" value={organization.id} name="id" />

        {/* Group identifiers differ per identity provider, and the field
            stores whatever the IdP returns in the user's `groups` attribute.
            Spell out the convention so owners don't paste the wrong value. */}
        <div className="rounded border border-gray-200 bg-gray-50 p-3 text-[14px] text-gray-600">
          <p>
            请在下方将身份提供商的用户组映射到系统角色。只需映射实际使用的角色——
            至少需要<b>一组</b>映射，其余可留空。
          </p>
          <p className="mt-2">
            输入身份提供商在用户的 <b>groups</b> 声明中发送的值。
            <b>Google Workspace</b> 返回组<b>名称</b>；
            <b>Microsoft Entra</b> 返回组 <b>Object ID</b>；
            <b>Okta</b>{" "}
            及大多数其他提供商返回组<b>名称</b>（取决于 groups
            属性语句的配置方式）；<b>Shibboleth</b> 从{" "}
            <b>isMemberOf</b>、<b>eduPersonEntitlement</b> 或{" "}
            <b>eduPersonScopedAffiliation</b>{" "}
            属性中提供值（例如 <b>staff@your.edu</b>、Grouper
            路径或组名/DN）。匹配时会去除首尾空白且不区分大小写，但请按身份提供商发送的原样粘贴值。
          </p>
          <p className="mt-2">
            每个字段接受<b>一个或多个组 ID，以逗号分隔</b>（例如{" "}
            <b>it-admins, shelf-admins</b>）；当多个身份提供商用户组需要映射到同一角色时很有用。
          </p>
        </div>

        <FormRow
          rowLabel={"SSO 域名"}
          className="border-b-0 pb-[10px]"
          subHeading={
            "此工作空间关联的域名。如需修改，请联系技术支持。"
          }
          required
        >
          <Input
            label="SSO 域名"
            hideLabel
            disabled={true}
            className="disabled w-full"
            defaultValue={organization.ssoDetails.domain}
            required
          />
        </FormRow>

        <FormRow
          rowLabel={"管理员角色组"}
          subHeading={
            <div>
              应映射到<b>管理员</b>角色的组标识符。
            </div>
          }
          className="border-b-0 pb-[10px]"
        >
          <Input
            label={"管理员角色组"}
            hideLabel
            className="w-full"
            name={zo.fields.adminGroupId()}
            error={
              validationErrors?.adminGroupId?.message ||
              zo.errors.adminGroupId()?.message
            }
            defaultValue={organization.ssoDetails.adminGroupId || undefined}
          />
        </FormRow>

        <FormRow
          rowLabel={"设备管理员角色组"}
          subHeading={
            <div>
              应映射到<b>设备管理员</b>角色的组标识符。
            </div>
          }
          className="border-b-0 pb-[10px]"
        >
          <Input
            label={"设备管理员角色组"}
            hideLabel
            className="w-full"
            name={zo.fields.managerGroupId()}
            error={
              validationErrors?.managerGroupId?.message ||
              zo.errors.managerGroupId()?.message
            }
            defaultValue={organization.ssoDetails.managerGroupId || undefined}
          />
        </FormRow>

        <FormRow
          rowLabel={"自助用户角色组"}
          subHeading={
            <div>
              应映射到<b>自助用户</b>角色的组标识符。
            </div>
          }
          className="border-b-0 pb-[10px]"
        >
          <Input
            label={"自助用户角色组"}
            hideLabel
            name={zo.fields.selfServiceGroupId()}
            error={
              validationErrors?.selfServiceGroupId?.message ||
              zo.errors.selfServiceGroupId()?.message
            }
            defaultValue={
              organization.ssoDetails.selfServiceGroupId || undefined
            }
            className="w-full"
          />
        </FormRow>
        <FormRow
          rowLabel={"普通用户角色组"}
          subHeading={
            <div>
              应映射到<b>普通用户</b>角色的组标识符。
            </div>
          }
          className="border-b-0 pb-[10px]"
        >
          <Input
            label={"普通用户角色组"}
            hideLabel
            name={zo.fields.baseUserGroupId()}
            error={
              validationErrors?.baseUserGroupId?.message ||
              zo.errors.baseUserGroupId()?.message
            }
            defaultValue={organization.ssoDetails.baseUserGroupId || undefined}
            className="w-full"
          />
        </FormRow>
        <div className="text-right">
          <Button type="submit" disabled={disabled} name="intent" value="sso">
            {disabled ? <Spinner /> : "保存"}
          </Button>
        </div>
      </Card>
    </fetcher.Form>
  ) : null;
};

const WorkspaceScimTokensSection = ({
  scimEnabled,
  scimTokens,
  className,
}: {
  scimEnabled?: boolean;
  scimTokens?: ScimTokenItem[];
  className?: string;
}) => {
  const { organization } = useLoaderData<typeof loader>();
  const { ownsWorkspace: isOwner } = useRoleAccess();
  const generateFetcher = useFetcher({ key: "generateScimToken" });
  const deleteFetcher = useFetcher({ key: "deleteScimToken" });
  const generateDisabled = useDisabled(generateFetcher);
  const [revealedToken, setRevealedToken] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [dismissedToken, setDismissedToken] = useState<string | null>(null);
  const [tokenToDelete, setTokenToDelete] = useState<ScimTokenItem | null>(
    null
  );
  const labelInputRef = useRef<HTMLInputElement>(null);

  // Extract the raw token from the generate action response
  const generateData = generateFetcher.data as
    | { rawToken?: string }
    | undefined;
  const newToken = generateData?.rawToken;

  // Show dialog when a new token is generated (but not if already dismissed)
  useEffect(() => {
    if (newToken && newToken !== revealedToken && newToken !== dismissedToken) {
      setRevealedToken(newToken);
      setCopied(false);
      if (labelInputRef.current) {
        labelInputRef.current.value = "";
      }
    }
  }, [newToken, revealedToken, dismissedToken]);

  const handleCopy = useCallback(() => {
    if (revealedToken) {
      void navigator.clipboard.writeText(revealedToken);
      setCopied(true);
    }
  }, [revealedToken]);

  if (
    !scimEnabled ||
    !isOwner ||
    !organization.enabledSso ||
    !organization.ssoDetails
  ) {
    return null;
  }

  return (
    <>
      <Card
        id={GENERAL_SETTINGS_ANCHORS.scim}
        className={tw("my-0", className)}
      >
        <div className="border-b pb-5">
          <CardTitle as="h2">SCIM 用户同步</CardTitle>
          <p className="text-sm text-gray-600">
            管理用于 SCIM 用户同步的访问令牌（例如 Microsoft Entra ID）。
          </p>
        </div>

        {/* Token list */}
        {scimTokens && scimTokens.length > 0 ? (
          <div className="mt-4">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b text-xs text-gray-500">
                  <th className="pb-2 font-medium">标签</th>
                  <th className="pb-2 font-medium">创建时间</th>
                  <th className="pb-2 font-medium">最后使用</th>
                  <th className="pb-2 text-right font-medium">操作</th>
                </tr>
              </thead>
              <tbody>
                {scimTokens.map((token) => (
                  <tr key={token.id} className="border-b last:border-b-0">
                    <td className="py-3 font-medium">{token.label}</td>
                    <td className="py-3 text-gray-600">
                      <DateS date={token.createdAt} />
                    </td>
                    <td className="py-3 text-gray-600">
                      {token.lastUsedAt ? (
                        <DateS date={token.lastUsedAt} />
                      ) : (
                        <span className="text-gray-400">从未</span>
                      )}
                    </td>
                    <td className="py-3 text-right">
                      <Button
                        type="button"
                        variant="secondary"
                        className="text-error-500 hover:text-error-600"
                        onClick={() => setTokenToDelete(token)}
                      >
                        删除
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="mt-4 text-sm text-gray-500">
            暂无有效的 SCIM 令牌。生成一个令牌以启用 SCIM 用户同步。
          </p>
        )}

        {/* Generate form */}
        <generateFetcher.Form method="post" className="mt-4 flex gap-2">
          <Input
            ref={labelInputRef}
            label="令牌标签"
            hideLabel
            name="label"
            placeholder="令牌标签（例如 Entra ID 生产环境）"
            className="flex-1"
            required
          />
          <Button
            type="submit"
            name="intent"
            value="generateScimToken"
            disabled={generateDisabled}
          >
            {generateDisabled ? <Spinner /> : "生成令牌"}
          </Button>
        </generateFetcher.Form>
      </Card>

      {/* Delete confirmation dialog */}
      <AlertDialog
        open={!!tokenToDelete}
        onOpenChange={(open) => {
          if (!open) setTokenToDelete(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除 SCIM 令牌</AlertDialogTitle>
            <AlertDialogDescription>
              确定要删除令牌“{tokenToDelete?.label}”吗？使用该令牌的
              SCIM 集成会立即停止工作。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button
              type="button"
              variant="secondary"
              onClick={() => setTokenToDelete(null)}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="primary"
              className="bg-error-500 hover:bg-error-600"
              onClick={async () => {
                if (tokenToDelete) {
                  await deleteFetcher.submit(
                    { intent: "deleteScimToken", tokenId: tokenToDelete.id },
                    { method: "post" }
                  );
                  setTokenToDelete(null);
                }
              }}
            >
              删除
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Token reveal dialog */}
      <AlertDialog
        open={!!revealedToken}
        onOpenChange={(open) => {
          if (!open) {
            setDismissedToken(revealedToken);
            setRevealedToken(null);
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>SCIM 令牌已生成</AlertDialogTitle>
            <AlertDialogDescription>
              请立即复制此令牌，之后不会再次显示。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="my-2">
            <code className="block break-all rounded border bg-gray-50 p-3 text-sm">
              {revealedToken}
            </code>
          </div>
          <AlertDialogFooter>
            <Button type="button" variant="secondary" onClick={handleCopy}>
              {copied ? "已复制！" : "复制到剪贴板"}
            </Button>
            <Button
              type="button"
              onClick={() => {
                setDismissedToken(revealedToken);
                setRevealedToken(null);
              }}
            >
              完成
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
};
