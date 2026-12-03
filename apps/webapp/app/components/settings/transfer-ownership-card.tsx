import { useState } from "react";
import { Form, Link, useActionData } from "react-router";
import { useZorm } from "react-zorm";
import { z } from "zod";
import { useCanTransferOwnership } from "~/hooks/use-can-transfer-ownership";
import { useCurrentOrganization } from "~/hooks/use-current-organization";
import { useDisabled } from "~/hooks/use-disabled";
import { getValidationErrors } from "~/utils/http";
import type { DataOrErrorResponse } from "~/utils/http.server";
import { GENERAL_SETTINGS_ANCHORS } from "~/utils/settings-card-anchors";
import type { OwnerSubscriptionInfo } from "~/utils/stripe.server";
import { tw } from "~/utils/tw";
import type { UserNameFields } from "~/utils/user";
import { resolveTeamMemberName } from "~/utils/user";
import { InnerLabel } from "../forms/inner-label";
import Input from "../forms/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../forms/select";
import Icon from "../icons/icon";
import { Button } from "../shared/button";
import { Card, CardTitle } from "../shared/card";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "../shared/modal";
import { WarningBox } from "../shared/warning-box";
import When from "../when/when";

type Admin = UserNameFields & {
  id: string;
  email: string;
};

/** Knowledge-base walkthrough linked from every state of the transfer card */
export const TRANSFER_OWNERSHIP_KB_URL =
  "https://www.shelf.nu/knowledge-base/transfer-workspace-ownership";

type TransferOwnershipCardProps = {
  className?: string;
  /** Form action URL. Defaults to "/settings/general" */
  action?: string;
  /** Organization name for confirmation input. If not provided, uses currentOrganization from context */
  organizationName?: string;
  /** List of admins eligible to become the new owner */
  admins: Admin[];
  /** Subscription info for the current workspace owner */
  ownerSubscriptionInfo: OwnerSubscriptionInfo;
  /** Number of other team workspaces the owner has */
  ownerOtherTeamWorkspacesCount: number;
  /** Whether premium/subscription features are enabled */
  premiumIsEnabled: boolean;
  /**
   * Whether the workspace shown is a PERSONAL workspace. Personal workspaces
   * cannot be transferred, so the card explains the account-email alternative
   * instead of rendering the transfer flow. The admin-dashboard usage always
   * targets TEAM workspaces and omits this.
   */
  isPersonalWorkspace?: boolean;
};

function LearnMoreLink() {
  return (
    <Link
      to={TRANSFER_OWNERSHIP_KB_URL}
      target="_blank"
      rel="noopener noreferrer"
      className="underline"
    >
      Learn more
    </Link>
  );
}

export const TransferOwnershipSchema = z.object({
  newOwner: z.string().min(1, "New owner is required"),
  agreeConditions: z
    .string({
      required_error: "You must agree to changing the owner of the workspace",
    })
    .transform((value) => value === "on")
    .pipe(
      z.boolean().refine((value) => value, {
        message: "You must agree to changing the owner of the workspace",
      })
    ),
  transferSubscription: z
    .string()
    .optional()
    .transform((value) => value === "on"),
});

// react-doctor:no-giant-component — deferred for follow-up refactor
export default function TransferOwnershipCard({
  className,
  action = "/settings/general",
  organizationName,
  admins,
  ownerSubscriptionInfo,
  ownerOtherTeamWorkspacesCount,
  premiumIsEnabled,
  isPersonalWorkspace = false,
}: TransferOwnershipCardProps) {
  const canTransferOwnership = useCanTransferOwnership();
  const [confirmationInput, setConfirmationInput] = useState("");
  const [selectedOwner, setSelectedOwner] = useState<Admin | null>(null);
  const [transferSubscription, setTransferSubscription] = useState(false);
  const disabled = useDisabled();
  const currentOrganization = useCurrentOrganization();

  // Use provided organizationName or fall back to currentOrganization
  const confirmationOrgName = organizationName ?? currentOrganization?.name;

  /**
   * Shown to non-owner members so they know who to ask. Safe to read from
   * context here: the non-owner branch only renders on the settings page,
   * where currentOrganization is the workspace being viewed.
   */
  const ownerEmail = currentOrganization?.owner?.email;

  const zo = useZorm("TransferOwnership", TransferOwnershipSchema);
  const actionData = useActionData<DataOrErrorResponse>();

  /** This handles server side errors in case client side validation fails */
  const validationErrors = getValidationErrors<typeof TransferOwnershipSchema>(
    actionData?.error
  );

  // Check if current owner has subscriptions that could be transferred
  const ownerHasSubscription =
    premiumIsEnabled && ownerSubscriptionInfo?.hasActiveSubscription;

  const subscriptionCount = ownerSubscriptionInfo?.subscriptions?.length ?? 0;

  // Get general server error (non-validation errors like "user already has subscription")
  const serverError =
    actionData?.error?.message && !validationErrors
      ? actionData.error.message
      : null;

  /** Personal workspaces cannot be transferred — the server rejects them too */
  if (isPersonalWorkspace) {
    return (
      <Card
        className={tw(className)}
        id={GENERAL_SETTINGS_ANCHORS.transferOwnership}
      >
        <CardTitle as="h4" className="mb-1">
          转移工作空间所有权
        </CardTitle>
        <p className="mb-2 text-sm text-gray-600">
          个人工作空间不能转移。如需把账户交给他人，请修改账户邮箱。
          <LearnMoreLink />
        </p>
        <Button to="/account-details/general" variant="secondary">
          Go to account settings
        </Button>
      </Card>
    );
  }

  /** Non-owners cannot transfer, but must still be able to discover who can */
  if (!canTransferOwnership) {
    return (
      <Card
        className={tw(className)}
        id={GENERAL_SETTINGS_ANCHORS.transferOwnership}
      >
        <CardTitle as="h4" className="mb-1">
          转移工作空间所有权
        </CardTitle>
        <p className="text-sm text-gray-600">
          只有工作空间所有者
          {ownerEmail ? ` (${ownerEmail})` : ""} 可以转移此工作空间的所有权。
          <LearnMoreLink />
        </p>
      </Card>
    );
  }

  return (
    <Card
      className={tw(className)}
      id={GENERAL_SETTINGS_ANCHORS.transferOwnership}
    >
      <CardTitle as="h4" className="mb-1">
        转移工作空间所有权
      </CardTitle>
      <p className="mb-2 text-sm text-gray-600">
        将工作空间转移给其他用户。新所有者必须已是本工作空间的管理员。
        <LearnMoreLink />
      </p>

      <When
        truthy={admins.length > 0}
        fallback={
          <Button
            type="button"
            disabled={{
              reason:
                "此工作空间没有管理员。请先将某位成员设为管理员，再转移所有权。",
            }}
          >
            转移所有权
          </Button>
        }
      >
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button type="button" variant="secondary">
              转移所有权
            </Button>
          </AlertDialogTrigger>

          <AlertDialogContent aria-describedby="转移所有权">
            <AlertDialogHeader>
              <AlertDialogTitle>转移工作空间所有权</AlertDialogTitle>
              <AlertDialogDescription>
                将工作空间转移给其他用户。新所有者必须已是本工作空间的管理员。
              </AlertDialogDescription>
            </AlertDialogHeader>

            <Form
              method="POST"
              encType="multipart/form-data"
              ref={zo.ref}
              action={action}
            >
              <input type="hidden" name="intent" value="transfer-ownership" />

              {/* Server error display */}
              <When truthy={!!serverError}>
                <p className="mb-4 text-sm text-error-500">{serverError}</p>
              </When>

              <InnerLabel>新所有者</InnerLabel>
              <Select
                name={zo.fields.newOwner()}
                onValueChange={(value) => {
                  const newOwner = admins.find((admin) => admin.id === value);
                  setSelectedOwner(newOwner ?? null);
                  // Reset subscription transfer checkbox when changing owner
                  setTransferSubscription(false);
                }}
              >
                <SelectTrigger>
                  <SelectValue placeholder="选择新所有者" />
                </SelectTrigger>

                <SelectContent>
                  {admins.map((admin) => (
                    <SelectItem key={admin.id} value={admin.id}>
                      {resolveTeamMemberName({ name: "", user: admin }, true)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              <When
                truthy={
                  !!(
                    validationErrors?.newOwner?.message ||
                    zo.errors?.newOwner()?.message
                  )
                }
              >
                <p className="text-sm text-error-500">
                  {validationErrors?.newOwner?.message ||
                    zo.errors?.newOwner()?.message}
                </p>
              </When>

              <When truthy={!!selectedOwner}>
                {/* Subscription Info Section */}
                <When truthy={ownerHasSubscription}>
                  <div className="mt-4 rounded-md border border-gray-200 bg-gray-50 p-4">
                    <div className="flex items-center gap-2 font-medium">
                      <Icon icon="coins" />
                      <span>订阅信息</span>
                    </div>
                    <p className="mt-2 text-sm text-gray-600">
                      你有以下生效中的
                      {subscriptionCount === 1 ? "订阅" : "订阅"}：
                    </p>
                    <ul className="mt-1 list-inside list-disc text-sm text-gray-600">
                      {ownerSubscriptionInfo.subscriptions.map((sub) => (
                        <li key={`${sub.subscriptionId}-${sub.type}`}>
                          <span className="font-semibold">
                            {sub.subscriptionName}
                          </span>
                          {sub.type === "addon" ? " (add-on)" : ""}
                        </li>
                      ))}
                    </ul>

                    <div className="mt-3">
                      <div className="flex cursor-pointer select-none items-start gap-2 py-2 text-sm">
                        <input
                          id="transferSubscription"
                          name="transferSubscription"
                          type="checkbox"
                          checked={transferSubscription}
                          onChange={(e) =>
                            setTransferSubscription(e.target.checked)
                          }
                          aria-describedby="transferSubscription-description"
                          className="mt-0.5 rounded-sm checked:bg-primary focus-within:ring-primary checked:hover:bg-primary checked:focus:bg-primary"
                        />
                        <div>
                          <label
                            htmlFor="transferSubscription"
                            className="font-medium"
                          >
                            Transfer my{" "}
                            {subscriptionCount === 1
                              ? "subscription"
                              : "subscriptions"}{" "}
                            to the new owner
                          </label>
                          <p
                            id="transferSubscription-description"
                            className="mt-1 text-gray-500"
                          >
                            The new owner will continue with the current billing{" "}
                            {subscriptionCount === 1 ? "cycle" : "cycles"}. They
                            will need to add their own payment method before the
                            next billing date.
                          </p>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Warning for multiple workspaces */}
                  <When
                    truthy={
                      transferSubscription && ownerOtherTeamWorkspacesCount > 0
                    }
                  >
                    <WarningBox className="mt-3">
                      <span className="font-semibold">
                        Multiple workspaces affected
                      </span>
                      <p className="mt-1 text-sm">
                        You own {ownerOtherTeamWorkspacesCount} other team{" "}
                        {ownerOtherTeamWorkspacesCount === 1
                          ? "workspace"
                          : "workspaces"}
                        . If you transfer your subscription, those workspaces
                        will lose premium features until you subscribe again.
                      </p>
                    </WarningBox>
                  </When>
                </When>

                <p className="mb-2 mt-4">
                  你即将把此工作空间的所有权转移给
                  <span className="ml-1 font-semibold">
                    {resolveTeamMemberName(
                      { name: "", user: selectedOwner },
                      true
                    )}
                  </span>
                  。此操作不可撤销。
                </p>
                <p>警告——你将：</p>
                <ul className="mb-2 list-inside list-disc">
                  <li>失去此工作空间的所有者控制权</li>
                  <li>无法再管理账单</li>
                  <li>变为管理员成员</li>
                  <When truthy={transferSubscription}>
                    <li>
                      将你的
                      {subscriptionCount === 1 ? "订阅" : "订阅"}转移给{" "}
                      {resolveTeamMemberName(
                        { name: "", user: selectedOwner },
                        true
                      )}
                    </li>
                  </When>
                </ul>

                <div className="mb-2">
                  <p>要确认转移，请完整输入下方显示的工作空间名称：</p>
                  <Input
                    label=""
                    placeholder="输入工作空间名称以确认"
                    value={confirmationInput}
                    onChange={(event) => {
                      setConfirmationInput(event.target.value);
                    }}
                  />
                  <p className="text-sm text-gray-500">
                    应输入：{confirmationOrgName}
                  </p>
                </div>

                <div>
                  <label
                    htmlFor={zo.fields.agreeConditions()}
                    className={tw(
                      "flex cursor-pointer select-none items-center gap-2 py-2 text-sm"
                    )}
                  >
                    <input
                      id={zo.fields.agreeConditions()}
                      name={zo.fields.agreeConditions()}
                      type="checkbox"
                      className="rounded-sm checked:bg-primary focus-within:ring-primary checked:hover:bg-primary checked:focus:bg-primary"
                    />

                    <span>I understand this action cannot be undone.</span>
                  </label>
                  <When
                    truthy={
                      !!(
                        validationErrors?.agreeConditions?.message ||
                        zo.errors?.agreeConditions()?.message
                      )
                    }
                  >
                    <p className="text-sm text-error-500">
                      {validationErrors?.agreeConditions?.message ||
                        zo.errors?.agreeConditions()?.message}
                    </p>
                  </When>
                </div>
              </When>

              <AlertDialogFooter className="mt-4 flex items-center gap-2">
                <AlertDialogCancel asChild>
                  <Button
                    disabled={disabled}
                    className="flex-1"
                    variant="secondary"
                    type="button"
                  >
                    Cancel
                  </Button>
                </AlertDialogCancel>

                <Button
                  type="submit"
                  className="flex-1"
                  disabled={
                    !selectedOwner
                      ? { reason: "Please select a new owner." }
                      : confirmationInput !== confirmationOrgName
                      ? {
                          reason: "Please type the workspace name to confirm.",
                        }
                      : disabled
                  }
                >
                  转移所有权
                </Button>
              </AlertDialogFooter>
            </Form>
          </AlertDialogContent>
        </AlertDialog>
      </When>
    </Card>
  );
}
