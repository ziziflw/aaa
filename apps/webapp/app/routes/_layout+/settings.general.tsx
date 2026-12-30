import { Currency, OrganizationType } from "@prisma/client";
import { parseFormData } from "@remix-run/form-data-parser";
import type {
  ActionFunctionArgs,
  LoaderFunctionArgs,
  MetaFunction,
} from "react-router";
import { data, redirect, useLoaderData } from "react-router";

import { z } from "zod";
import { ErrorContent } from "~/components/errors";
import type { HeaderData } from "~/components/layout/header/types";
import ContentSection from "~/components/pineapple/layout/content-section";

import TransferOwnershipCard, {
  TransferOwnershipSchema,
} from "~/components/settings/transfer-ownership-card";

import {
  EditGeneralWorkspaceSettingsFormSchema,
  EditWorkspacePermissionsSettingsFormSchema,
  EditWorkspaceSSOSettingsFormSchema,
  WorkspaceEditForms,
} from "~/components/workspace/edit-form";
import {
  MANAGERS_CAN_EDIT_ASSETS_INTENT,
  ManagersCanEditAssetsSchema,
} from "~/components/workspace/managers-can-edit-assets-form";
import { config } from "~/config/shelf.config";
import { db } from "~/database/db.server";
import {
  getOrganizationAdmins,
  transferOwnership,
  updateOrganization,
  updateOrganizationManagersCanEditAssets,
  updateOrganizationPermissions,
} from "~/modules/organization/service.server";
import { generateScimToken } from "~/modules/scim/auth.server";
import { getOrganizationTierLimit } from "~/modules/tier/service.server";
import { appendToMetaTitle } from "~/utils/append-to-meta-title";
import { resolveShowShelfBranding } from "~/utils/branding";
import { DEFAULT_MAX_IMAGE_UPLOAD_SIZE } from "~/utils/constants";
import { sendNotification } from "~/utils/emitter/send-notification.server";
import { ShelfError, makeShelfError } from "~/utils/error";
import { isMaxFileSizeError } from "~/utils/form-data-parse-errors.server";
import { payload, error, parseData } from "~/utils/http.server";
import {
  PermissionAction,
  PermissionEntity,
} from "~/utils/permissions/permission.data";
import {
  assertIsOrganizationOwner,
  requirePermission,
} from "~/utils/roles.server";
import {
  getOwnerSubscriptionInfo,
  premiumIsEnabled,
} from "~/utils/stripe.server";
import { canHideShelfBranding } from "~/utils/subscription.server";
import { resolveUserDisplayName } from "~/utils/user";

export async function loader({ context, request }: LoaderFunctionArgs) {
  const authSession = context.getSession();
  const { userId } = authSession;

  try {
    const { organizationId, organizations, currentOrganization, access } =
      await requirePermission({
        userId: authSession.userId,
        request,
        entity: PermissionEntity.generalSettings,
        action: PermissionAction.read,
      });

    const [user, tierLimit, admins, ownerSubscriptionInfo, scimTokens] =
      await Promise.all([
        db.user
          .findUniqueOrThrow({
            where: {
              id: userId,
            },
            select: {
              firstName: true,
              displayName: true,
              tierId: true,
              userOrganizations: {
                include: {
                  organization: {
                    include: {
                      ssoDetails: true,
                      _count: {
                        select: {
                          assets: true,
                          members: true,
                          locations: true,
                        },
                      },
                      owner: {
                        select: {
                          id: true,
                          firstName: true,
                          lastName: true,
                          displayName: true,
                          profilePicture: true,
                        },
                      },
                    },
                  },
                },
              },
            },
          })
          .catch((cause) => {
            throw new ShelfError({
              cause,
              message: "User not found",
              additionalData: { userId, organizationId },
              label: "Settings",
            });
          }),
        /* Check the tier limit */
        getOrganizationTierLimit({
          organizationId,
          organizations,
        }),

        getOrganizationAdmins({ organizationId }),
        // Get subscription info for the workspace owner (for transfer dialog)
        getOwnerSubscriptionInfo(currentOrganization.userId, organizationId),
        // Load SCIM tokens for SSO-enabled organizations. Skipped entirely when
        // the SCIM feature flag is off, so a deployment with SCIM disabled never
        // queries the table.
        config.enableScim && currentOrganization.enabledSso
          ? db.scimToken.findMany({
              where: { organizationId },
              select: {
                id: true,
                label: true,
                lastUsedAt: true,
                createdAt: true,
              },
              orderBy: { createdAt: "desc" },
            })
          : Promise.resolve([]),
      ]);

    const header: HeaderData = {
      title: "常规",
    };

    const canHideBranding = canHideShelfBranding(tierLimit);

    // Team tier users can only hide branding on team workspaces
    // Plus tier users can only hide branding on personal workspaces
    const canHideBrandingForThisWorkspace =
      canHideBranding &&
      (currentOrganization.type === OrganizationType.TEAM ||
        user.tierId === "tier_1");

    // Count owner's other team workspaces (for warning about tier downgrade)
    const ownerOtherTeamWorkspacesCount = await db.organization.count({
      where: {
        userId: currentOrganization.userId,
        type: OrganizationType.TEAM,
        id: { not: currentOrganization.id },
      },
    });

    return payload({
      header,
      organization: currentOrganization,
      canHideShelfBranding: canHideBrandingForThisWorkspace,
      user,
      curriences: Object.keys(Currency),
      isPersonalWorkspace:
        currentOrganization.type === OrganizationType.PERSONAL,
      admins,
      ownerSubscriptionInfo,
      ownerOtherTeamWorkspacesCount,
      premiumIsEnabled,
      isOwner: access.ownsWorkspace,
      // Surfaced through the loader (not read from `config` in the component):
      // ENABLE_SCIM is server-only and absent from `getBrowserEnv()`, so a
      // client-side `config.enableScim` would always be false.
      scimEnabled: config.enableScim,
      scimTokens: scimTokens.map((t) => ({
        id: t.id,
        label: t.label,
        createdAt: t.createdAt.toISOString(),
        lastUsedAt: t.lastUsedAt?.toISOString() ?? null,
      })),
    });
  } catch (cause) {
    const reason = makeShelfError(cause, { userId });
    throw data(error(reason), { status: reason.status });
  }
}

export const handle = {
  breadcrumb: () => "常规",
};

export const meta: MetaFunction<typeof loader> = ({ data }) => [
  { title: data ? appendToMetaTitle(data.header.title) : "" },
];

export const ErrorBoundary = () => <ErrorContent />;

export async function action({ context, request }: ActionFunctionArgs) {
  const authSession = context.getSession();
  const { userId } = authSession;

  try {
    const {
      organizationId,
      currentOrganization,
      access,
      organizations,
      userOrganizations,
    } = await requirePermission({
      userId: authSession.userId,
      request,
      entity: PermissionEntity.generalSettings,
      action: PermissionAction.update,
    });

    const [tierLimit, user] = await Promise.all([
      getOrganizationTierLimit({
        organizationId,
        organizations,
      }),
      db.user.findUniqueOrThrow({
        where: { id: userId },
        select: { tierId: true },
      }),
    ]);

    const canHideBranding = canHideShelfBranding(tierLimit);

    // Team tier users can only hide branding on team workspaces
    // Plus tier users can only hide branding on personal workspaces
    const canHideBrandingForThisWorkspace =
      canHideBranding &&
      (currentOrganization.type === OrganizationType.TEAM ||
        user.tierId === "tier_1");

    const clonedRequest = request.clone();
    const formData = await clonedRequest.formData();

    const { intent } = parseData(
      formData,
      z.object({
        intent: z.enum([
          "general",
          "permissions",
          MANAGERS_CAN_EDIT_ASSETS_INTENT,
          "sso",
          "transfer-ownership",
          "generateScimToken",
          "deleteScimToken",
        ]),
      }),
      {
        additionalData: {
          organizationId,
        },
      }
    );

    switch (intent) {
      case "general": {
        const schema = EditGeneralWorkspaceSettingsFormSchema(
          currentOrganization.type === "PERSONAL"
        );

        const payload = parseData(formData, schema, {
          additionalData: { userId, organizationId },
        });

        const {
          name,
          currency,
          id,
          qrIdDisplayPreference,
          showShelfBranding,
          showQrCodesOnPdfs,
        } = payload;

        /** User is allowed to edit his/her current organization only not other organizations. */
        if (currentOrganization.id !== id) {
          throw new ShelfError({
            cause: null,
            message: "You are not allowed to edit this organization.",
            label: "Organization",
            status: 403,
            shouldBeCaptured: false,
          });
        }

        let nextShowShelfBranding = resolveShowShelfBranding(
          showShelfBranding,
          currentOrganization.showShelfBranding
        );

        if (!canHideBrandingForThisWorkspace) {
          nextShowShelfBranding = true;
        }

        let formDataFile: FormData;
        try {
          formDataFile = await parseFormData(request, {
            maxFileSize: DEFAULT_MAX_IMAGE_UPLOAD_SIZE,
          });
        } catch (parseError) {
          if (isMaxFileSizeError(parseError)) {
            const reason = new ShelfError({
              cause: parseError,
              message: `Image size exceeds maximum allowed size of ${
                DEFAULT_MAX_IMAGE_UPLOAD_SIZE / (1024 * 1024)
              }MB`,
              status: 400,
              label: "Organization",
              additionalData: { organizationId, field: "image" },
              shouldBeCaptured: false,
            });
            return data(error(reason), { status: reason.status });
          }

          const reason = makeShelfError(parseError, { userId, organizationId });
          return data(error(reason), { status: reason.status });
        }

        const file = formDataFile.get("image") as File | null;

        await updateOrganization({
          id,
          name,
          image: file || null,
          userId: authSession.userId,
          currency,
          qrIdDisplayPreference,
          showShelfBranding: nextShowShelfBranding,
          // No tier gate and no resolver: the zod transform yields `undefined`
          // when the switch was not part of the submit, and `updateOrganization`
          // writes the column only for a real boolean.
          showQrCodesOnPdfs,
        });

        sendNotification({
          title: "工作空间已更新",
          message: "Your workspace  has been updated successfully",
          icon: { name: "success", variant: "success" },
          senderId: authSession.userId,
        });

        return redirect("/settings/general");
      }
      case "permissions": {
        const schema = EditWorkspacePermissionsSettingsFormSchema();

        const payload = parseData(formData, schema, {
          additionalData: { userId, organizationId },
        });

        const {
          id,
          selfServiceCanSeeCustody,
          selfServiceCanSeeBookings,
          baseUserCanSeeCustody,
          baseUserCanSeeBookings,
        } = payload;

        /** User is allowed to edit his/her current organization only not other organizations. */
        if (currentOrganization.id !== id) {
          throw new ShelfError({
            cause: null,
            message: "You are not allowed to edit this organization.",
            label: "Organization",
            status: 403,
            shouldBeCaptured: false,
          });
        }

        await updateOrganizationPermissions({
          id,
          configuration: {
            selfServiceCanSeeCustody,
            selfServiceCanSeeBookings,
            baseUserCanSeeCustody,
            baseUserCanSeeBookings,
          },
        });

        sendNotification({
          title: "工作空间已更新",
          message: "Your workspace  has been updated successfully",
          icon: { name: "success", variant: "success" },
          senderId: authSession.userId,
        });

        return redirect("/settings/general");
      }
      case MANAGERS_CAN_EDIT_ASSETS_INTENT: {
        // Owner-only: the switch widens what a role may change, so an
        // Administrator cannot grant it. It has its own intent; the
        // "permissions" intent above never reads or writes the column.
        assertIsOrganizationOwner({
          userOrganizations,
          organizationId,
          action: "change what Managers can do",
        });

        // The Permissions card only renders on a team workspace; a personal
        // workspace has no Managers to grant anything to.
        if (currentOrganization.type !== OrganizationType.TEAM) {
          throw new ShelfError({
            cause: null,
            message: "Manager permissions exist only on team workspaces.",
            label: "Organization",
            status: 400,
            shouldBeCaptured: false,
          });
        }

        const { managersCanEditAssets } = parseData(
          formData,
          ManagersCanEditAssetsSchema,
          { additionalData: { userId, organizationId, intent } }
        );

        await updateOrganizationManagersCanEditAssets({
          id: organizationId,
          managersCanEditAssets,
        });

        sendNotification({
          title: "工作空间已更新",
          message: managersCanEditAssets
            ? "现在允许管理员添加和编辑设备与套装。"
            : "管理员不再可以添加或编辑设备与套装。",
          icon: { name: "success", variant: "success" },
          senderId: authSession.userId,
        });

        return data(payload({ success: true }), { status: 200 });
      }
      case "sso": {
        if (!access.ownsWorkspace) {
          throw new ShelfError({
            cause: null,
            title: "权限不足",
            message: "You are not allowed to edit SSO settings.",
            label: "Settings",
            status: 403,
            shouldBeCaptured: false,
          });
        }

        if (!currentOrganization.enabledSso) {
          throw new ShelfError({
            cause: null,
            message: "SSO is not enabled for this organization.",
            label: "Settings",
            status: 400,
            shouldBeCaptured: false,
          });
        }
        const schema = EditWorkspaceSSOSettingsFormSchema(
          currentOrganization.enabledSso
        );

        const payload = parseData(formData, schema, {
          additionalData: { userId, organizationId },
        });

        const {
          id,
          selfServiceGroupId,
          adminGroupId,
          managerGroupId,
          baseUserGroupId,
        } = payload;

        /** User is allowed to edit his/her current organization only not other organizations. */
        if (currentOrganization.id !== id) {
          throw new ShelfError({
            cause: null,
            message: "You are not allowed to edit this organization.",
            label: "Organization",
            status: 403,
            shouldBeCaptured: false,
          });
        }

        await updateOrganization({
          id,
          userId: authSession.userId,
          ssoDetails: {
            selfServiceGroupId: selfServiceGroupId as string,
            adminGroupId: adminGroupId as string,
            managerGroupId: managerGroupId as string,
            baseUserGroupId: baseUserGroupId as string,
          },
        });

        sendNotification({
          title: "工作空间已更新",
          message: "工作空间已成功更新。",
          icon: { name: "success", variant: "success" },
          senderId: authSession.userId,
        });

        return redirect("/settings/general");
      }
      case "transfer-ownership": {
        // Defense in depth: the transfer card is hidden from non-owners, but a
        // hand-crafted POST must not be able to transfer the workspace either.
        // `requirePermission` above cannot catch this — ADMIN and OWNER share
        // every permission, so ownership has to be checked explicitly.
        if (!access.ownsWorkspace) {
          throw new ShelfError({
            cause: null,
            title: "权限不足",
            message: "Only the workspace owner can transfer ownership.",
            label: "Settings",
            status: 403,
            // why: a blocked privilege escalation attempt is a client error, not
            // a server fault — it should not page anyone via Sentry
            shouldBeCaptured: false,
          });
        }

        const parsedData = parseData(formData, TransferOwnershipSchema, {
          additionalData: { userId, organizationId },
        });

        const { newOwner } = await transferOwnership({
          currentOrganization,
          newOwnerId: parsedData.newOwner,
          userId: authSession.userId,
          transferSubscription: parsedData.transferSubscription,
        });

        sendNotification({
          title: "所有权已转移",
          message: `已成功将「${
            currentOrganization.name
          }」的所有权转移给 ${resolveUserDisplayName(newOwner)}。`,
          icon: { name: "success", variant: "success" },
          senderId: authSession.userId,
        });

        return redirect("/assets");
      }
      case "generateScimToken": {
        // Defense in depth: the UI is hidden when SCIM is off, but a
        // hand-crafted POST must not be able to mint a token either.
        if (!config.enableScim) {
          throw new ShelfError({
            cause: null,
            message: "SCIM provisioning is not enabled on this instance.",
            label: "SCIM",
            status: 404,
            shouldBeCaptured: false,
          });
        }

        if (!access.ownsWorkspace) {
          throw new ShelfError({
            cause: null,
            title: "权限不足",
            message: "You are not allowed to manage SCIM tokens.",
            label: "SCIM",
            status: 403,
            shouldBeCaptured: false,
          });
        }

        if (!currentOrganization.enabledSso) {
          throw new ShelfError({
            cause: null,
            message: "SSO is not enabled for this organization.",
            label: "SCIM",
            status: 400,
            shouldBeCaptured: false,
          });
        }

        const { label: tokenLabel } = parseData(
          formData,
          z.object({ label: z.string().min(1, "Label is required") }),
          { additionalData: { userId, organizationId } }
        );

        const { rawToken, tokenHash } = generateScimToken();

        await db.scimToken.create({
          data: {
            tokenHash,
            label: tokenLabel,
            organizationId,
            createdById: userId,
          },
        });

        return payload({ rawToken });
      }
      case "deleteScimToken": {
        // Defense in depth — see generateScimToken above.
        if (!config.enableScim) {
          throw new ShelfError({
            cause: null,
            message: "SCIM provisioning is not enabled on this instance.",
            label: "SCIM",
            status: 404,
            shouldBeCaptured: false,
          });
        }

        if (!access.ownsWorkspace) {
          throw new ShelfError({
            cause: null,
            title: "权限不足",
            message: "You are not allowed to manage SCIM tokens.",
            label: "SCIM",
            status: 403,
            shouldBeCaptured: false,
          });
        }

        const { tokenId } = parseData(
          formData,
          z.object({ tokenId: z.string() }),
          { additionalData: { userId, organizationId } }
        );

        await db.scimToken.delete({
          where: {
            id: tokenId,
            organizationId, // Ensure token belongs to this organization
          },
        });

        sendNotification({
          title: "SCIM 令牌已删除",
          message: "SCIM 令牌已成功删除。",
          icon: { name: "success", variant: "success" },
          senderId: authSession.userId,
        });

        return redirect("/settings/general");
      }
      default: {
        throw new ShelfError({
          cause: null,
          message: "Invalid action",
          additionalData: { intent },
          label: "Team",
        });
      }
    }
  } catch (cause) {
    const reason = makeShelfError(cause, { userId });
    // File size errors are now handled in the validation above
    return data(error(reason), { status: reason.status });
  }
}

export default function GeneralPage() {
  const {
    organization,
    scimEnabled,
    scimTokens,
    admins,
    ownerSubscriptionInfo,
    ownerOtherTeamWorkspacesCount,
    premiumIsEnabled: premiumEnabled,
    isPersonalWorkspace,
    isOwner,
  } = useLoaderData<typeof loader>();
  return (
    <ContentSection
      title="常规设置"
      desc={
        isOwner
          ? "管理工作空间名称、货币、品牌与权限开关。"
          : "管理工作空间名称和主图。"
      }
    >
      <div className="flex flex-col">
        <WorkspaceEditForms
          name={organization.name}
          currency={organization.currency}
          qrIdDisplayPreference={organization.qrIdDisplayPreference}
          scimEnabled={scimEnabled}
          scimTokens={scimTokens}
          showManagersSwitch
          hideAdvancedSettings={!isOwner}
        />

        {isOwner ? (
          <TransferOwnershipCard
            admins={admins}
            ownerSubscriptionInfo={ownerSubscriptionInfo}
            ownerOtherTeamWorkspacesCount={ownerOtherTeamWorkspacesCount}
            premiumIsEnabled={premiumEnabled}
            isPersonalWorkspace={isPersonalWorkspace}
          />
        ) : null}
      </div>
    </ContentSection>
  );
}
