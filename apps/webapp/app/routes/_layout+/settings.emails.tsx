import { useState } from "react";
import { OrganizationType } from "@prisma/client";
import type {
  ActionFunctionArgs,
  LoaderFunctionArgs,
  MetaFunction,
} from "react-router";
import { data, Form, useActionData, useLoaderData } from "react-router";
import { useZorm } from "react-zorm";
import { z } from "zod";
import { ViewButtonGroup } from "~/components/calendar/view-button-group";
import { ErrorContent } from "~/components/errors";
import type { HeaderData } from "~/components/layout/header/types";
import { Button } from "~/components/shared/button";
import { CardTitle } from "~/components/shared/card";
import { useDisabled } from "~/hooks/use-disabled";
import { EMAIL_FOOTER_MAX_LENGTH } from "~/modules/email-footer/constants";
import { processEmailFooter } from "~/modules/email-footer/email-footer-validator.server";
import { updateOrganization } from "~/modules/organization/service.server";
import { appendToMetaTitle } from "~/utils/append-to-meta-title";
import { sendNotification } from "~/utils/emitter/send-notification.server";
import { ShelfError, makeShelfError } from "~/utils/error";
import { getValidationErrors } from "~/utils/http";
import { payload, error, parseData } from "~/utils/http.server";
import type { DataOrErrorResponse } from "~/utils/http.server";
import {
  PermissionAction,
  PermissionEntity,
} from "~/utils/permissions/permission.data";
import { requirePermission } from "~/utils/roles.server";
import { SECTION_ANCHOR_ATTRIBUTE } from "~/utils/section-anchor";
import { EMAIL_SETTINGS_ANCHORS } from "~/utils/settings-card-anchors";
import { SHOW_DESCRIPTIVE_TEXT } from "~/utils/ui-visibility";

export const emailFooterSchema = z.object({
  customEmailFooter: z.string().max(500).optional().default(""),
});

export async function loader({ context, request }: LoaderFunctionArgs) {
  const authSession = context.getSession();
  const { userId } = authSession;

  try {
    const { currentOrganization } = await requirePermission({
      userId: authSession.userId,
      request,
      entity: PermissionEntity.emailSettings,
      action: PermissionAction.read,
    });

    if (currentOrganization.type === OrganizationType.PERSONAL) {
      throw new ShelfError({
        cause: null,
        title: "Not allowed",
        message: "个人空间不支持邮件设置。",
        label: "Settings",
        shouldBeCaptured: false,
        status: 403,
      });
    }

    const header: HeaderData = {
      title: "邮件设置",
    };

    return payload({
      header,
      organization: currentOrganization,
    });
  } catch (cause) {
    const reason = makeShelfError(cause, { userId });
    throw data(error(reason), { status: reason.status });
  }
}

export const handle = {
  breadcrumb: () => "邮件",
};

export const meta: MetaFunction<typeof loader> = ({ data }) => [
  { title: data ? appendToMetaTitle(data.header.title) : "" },
];

export const ErrorBoundary = () => <ErrorContent />;

export async function action({ context, request }: ActionFunctionArgs) {
  const authSession = context.getSession();
  const { userId } = authSession;

  try {
    const { organizationId } = await requirePermission({
      userId: authSession.userId,
      request,
      entity: PermissionEntity.emailSettings,
      action: PermissionAction.update,
    });

    const formData = await request.formData();

    const { customEmailFooter } = parseData(formData, emailFooterSchema, {
      additionalData: { organizationId },
    });

    const result = processEmailFooter(customEmailFooter);

    if (!result.success) {
      return data(
        error(
          new ShelfError({
            cause: null,
            message: result.error || "邮件页脚无效",
            label: "Settings",
            shouldBeCaptured: false,
            additionalData: {
              validationErrors: {
                customEmailFooter: { message: result.error },
              },
            },
          })
        ),
        { status: 400 }
      );
    }

    await updateOrganization({
      id: organizationId,
      userId,
      customEmailFooter: result.message,
    });

    sendNotification({
      title: "设置已更新",
      message: "邮件页脚已更新",
      icon: { name: "success", variant: "success" },
      senderId: authSession.userId,
    });

    return data(payload({ success: true }), { status: 200 });
  } catch (cause) {
    const reason = makeShelfError(cause, { userId });
    return data(error(reason), { status: reason.status });
  }
}

export default function EmailSettingsPage() {
  const { organization } = useLoaderData<typeof loader>();
  const zo = useZorm("emailFooter", emailFooterSchema);
  const disabled = useDisabled();

  const actionData = useActionData<DataOrErrorResponse>();
  const validationErrors = getValidationErrors<typeof emailFooterSchema>(
    actionData?.error
  );

  const currentFooter = organization.customEmailFooter || "";
  const [charCount, setCharCount] = useState(currentFooter.length);
  const [footer预览, setFooter预览] = useState(currentFooter);
  const [previewMode, set预览Mode] = useState<"desktop" | "mobile">("desktop");

  return (
    <div className="flex flex-col gap-8 xl:flex-row">
      {/* Left column: Form */}
      <div
        id={EMAIL_SETTINGS_ANCHORS.customEmailFooter}
        {...{ [SECTION_ANCHOR_ATTRIBUTE]: "" }}
        className="flex flex-1 scroll-mt-4 flex-col gap-4"
      >
        <div>
          <CardTitle anchorId={EMAIL_SETTINGS_ANCHORS.customEmailFooter}>
            自定义邮件页脚
          </CardTitle>
          {SHOW_DESCRIPTIVE_TEXT ? (
            <p className="text-sm text-gray-600">
              添加一段显示在所有工作空间成员邮件底部的自定义内容。
            </p>
          ) : null}
        </div>

        <div className="rounded-lg border border-gray-200 bg-gray-50 p-4">
          <p className="mb-2 text-sm font-medium text-gray-700">
            该页脚会显示在以下邮件中：
          </p>
          <ul className="space-y-1 text-sm text-gray-600">
            <li>
              <span className="font-medium">预约：</span>
              预留、借出提醒、归还提醒、超期、完成、延长、取消、更新、删除
            </li>
            <li>
              <span className="font-medium">设备提醒：</span>提醒通知
            </li>
            <li>
              <span className="font-medium">邀请：</span>工作空间邀请邮件
            </li>
            <li>
              <span className="font-medium">权限：</span>权限撤销通知
            </li>
            <li>
              <span className="font-medium">盘点：</span>
              分配、取消、完成、提醒、超期通知
            </li>
            <li>
              <span className="font-medium">角色变更：</span>角色变更通知
            </li>
          </ul>
        </div>

        <Form method="POST" ref={zo.ref} className="flex flex-col gap-4">
          <div>
            <label
              htmlFor={zo.fields.customEmailFooter()}
              className="mb-1.5 block text-sm font-medium text-gray-700"
            >
              页脚内容
            </label>
            <textarea
              id={zo.fields.customEmailFooter()}
              name={zo.fields.customEmailFooter()}
              defaultValue={currentFooter}
              disabled={disabled}
              maxLength={EMAIL_FOOTER_MAX_LENGTH}
              rows={10}
              className="w-full rounded-lg border border-gray-300 px-3.5 py-2.5 text-sm text-gray-900 placeholder:text-gray-500 focus:border-primary-300 focus:outline-none focus:ring-2 focus:ring-primary-25 disabled:opacity-50"
              placeholder="例如：ACME 公司 - support@acme.com - 010-12345678"
              onChange={(e) => {
                setCharCount(e.target.value.length);
                setFooter预览(e.target.value);
              }}
            />
            {(validationErrors?.customEmailFooter?.message ||
              zo.errors.customEmailFooter()?.message) && (
              <p className="mt-1 text-sm text-error-500">
                {validationErrors?.customEmailFooter?.message ||
                  zo.errors.customEmailFooter()?.message}
              </p>
            )}
            <div className="mt-1 flex items-center justify-between">
              {SHOW_DESCRIPTIVE_TEXT ? (
                <p className="text-xs text-gray-500">
                  不允许链接；可填写邮箱地址和电话号码。
                </p>
              ) : null}
              <span className="text-xs text-gray-500">
                {charCount} / {EMAIL_FOOTER_MAX_LENGTH} 字符
              </span>
            </div>
          </div>

          {SHOW_DESCRIPTIVE_TEXT ? (
            <p className="text-xs text-gray-500">
              注意：包含特定内容的页脚可能影响邮件送达率和垃圾邮件评分。
            </p>
          ) : null}

          <div>
            <Button type="submit" disabled={disabled}>
              {disabled ? "保存中…" : "保存"}
            </Button>
          </div>
        </Form>
      </div>

      {/* Right column: Email preview */}
      <div className="flex-1">
        <div className="mb-2 flex items-center justify-between">
          <p className="text-sm font-medium text-gray-700">预览</p>
          <ViewButtonGroup
            views={[
              { label: "桌面", value: "desktop" },
              { label: "移动端", value: "mobile" },
            ]}
            currentView={previewMode}
            onViewChange={(v) => set预览Mode(v as "desktop" | "mobile")}
            size="xs"
          />
        </div>
        <Email预览
          footerText={footer预览}
          organizationName={organization.name}
          previewMode={previewMode}
        />
      </div>
    </div>
  );
}

/**
 * Hoisted preview-button styles. Extracted from the JSX to avoid an
 * inline `style={{ ... }}` object that allocates on every render and
 * trips react-doctor's `no-inline-exhaustive-style` check.
 *
 * Kept as CSS-in-JS (not Tailwind) because the preview intentionally
 * mirrors the transactional email template, which uses raw hex colours.
 */
const EMAIL_PREVIEW_VIEW_BUTTON_STYLE = {
  display: "inline-block",
  backgroundColor: "#EF6820",
  color: "white",
  fontSize: "14px",
  fontWeight: "700",
  padding: "10px 18px",
  borderRadius: "4px",
  marginBottom: "32px",
} as const;

/** Static email preview mimicking the booking email template */
function Email预览({
  footerText,
  organizationName,
  previewMode,
}: {
  footerText: string;
  organizationName: string;
  previewMode: "desktop" | "mobile";
}) {
  const isMobile = previewMode === "mobile";

  return (
    <div
      className="overflow-hidden rounded-xl border border-gray-300 shadow-lg"
      style={isMobile ? { maxWidth: "375px", margin: "0 auto" } : undefined}
    >
      {/* Title bar — macOS-style window chrome */}
      <div className="flex items-center gap-2 bg-[#3B3B3B] px-4 py-3">
        <span className="size-3 rounded-full bg-[#FF5F57]" />
        <span className="size-3 rounded-full bg-[#FEBC2E]" />
        <span className="size-3 rounded-full bg-[#28C840]" />
      </div>

      {/* Email header — From / To / Subject */}
      <div className="border-b border-gray-200 bg-gray-100 px-5 py-3 text-[13px] leading-relaxed text-gray-600">
        <p>
          <span className="text-gray-400">发件人：</span>{" "}
          <span className="text-gray-700">
            Shelf &lt;notifications@shelf.nu&gt;
          </span>
        </p>
        <p>
          <span className="text-gray-400">收件人：</span>{" "}
          <span className="text-gray-700">jane@example.com</span>
        </p>
        <p>
          <span className="text-gray-400">主题：</span>{" "}
          <span className="text-gray-700">
            ✅ 预约已预留（办公设备预约）- shelf.nu
          </span>
        </p>
      </div>

      {/* Email body viewport — scrollable gray area with white card */}
      <div
        className="overflow-y-auto bg-gray-200 p-6"
        style={{ maxHeight: "600px" }}
      >
        <div
          className="mx-auto rounded-lg bg-white shadow-sm"
          style={{
            maxWidth: "600px",
            fontFamily: "Arial, Helvetica, sans-serif",
          }}
        >
          {/* Matches Container from bookings-updates-template.tsx */}
          <div
            style={{
              padding: "32px 16px",
              textAlign: "center",
            }}
          >
            {/* Logo */}
            <div
              style={{
                display: "flex",
                justifyContent: "center",
                alignItems: "center",
                marginBottom: "32px",
              }}
            >
              <img
                src="/static/images/logo-full-color(x2).png"
                alt="Shelf logo"
                style={{ height: "32px", width: "auto" }}
              />
            </div>

            {/* Email heading */}
            <div style={{ margin: "32px" }}>
              <h1
                style={{
                  fontSize: "20px",
                  color: "#101828",
                  fontWeight: "600",
                  marginBottom: "16px",
                }}
              >
                Jane Doe 的预约
              </h1>
              <p style={{ fontSize: "16px", color: "#344054" }}>
                <span style={{ color: "#101828", fontWeight: "600" }}>
                  预约人：
                </span>{" "}
                John Smith，2026-01-14 15:30
              </p>
              <h2
                style={{
                  fontSize: "16px",
                  color: "#101828",
                  fontWeight: "600",
                  marginBottom: "16px",
                }}
              >
                办公设备预约 | 3 台设备
              </h2>
              <p style={{ fontSize: "16px", color: "#344054" }}>
                <span style={{ color: "#101828", fontWeight: "600" }}>
                  保管人：
                </span>{" "}
                Jane Doe
              </p>
              <p style={{ fontSize: "16px", color: "#344054" }}>
                <span style={{ color: "#101828", fontWeight: "600" }}>
                  开始：
                </span>{" "}
                2026-01-15 09:00
              </p>
              <p style={{ fontSize: "16px", color: "#344054" }}>
                <span style={{ color: "#101828", fontWeight: "600" }}>收件人：</span>{" "}
                2026-01-17 17:00
              </p>
            </div>

            {/* View button */}
            <div style={EMAIL_PREVIEW_VIEW_BUTTON_STYLE}>在应用中查看预约</div>

            {/* Custom footer - live preview */}
            {footerText ? (
              <p
                style={{
                  fontSize: "13px",
                  color: "#667085",
                  borderTop: "1px solid #EAECF0",
                  paddingTop: "16px",
                  marginTop: "16px",
                  whiteSpace: "pre-wrap",
                }}
              >
                {footerText}
              </p>
            ) : null}

            {/* Standard email footer */}
            <p
              style={{
                marginTop: "32px",
                fontSize: "14px",
                color: "#344054",
              }}
            >
              此邮件发送至 jane@example.com，因为该地址属于工作空间{" "}
              <span style={{ color: "#101828", fontWeight: "600" }}>
                &quot;{organizationName}&quot;
              </span>
              .
              <br /> 如果你不应收到此邮件，请联系工作空间所有者。
            </p>
            <p
              style={{
                fontSize: "14px",
                color: "#344054",
                marginBottom: "32px",
              }}
            >
              &copy; 2026 Shelf.nu
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
