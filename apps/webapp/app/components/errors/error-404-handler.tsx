import { useMemo, useState } from "react";
import type { CSSProperties } from "react";
import { Form } from "react-router";
import { CHANGE_CURRENT_ORGANIZATION_ACTION } from "~/modules/organization/constants";
import { appendToMetaTitle } from "~/utils/append-to-meta-title";
import { tw } from "~/utils/tw";
import type { Error404AdditionalData } from "./utils";
import { getModelLabelForEnumValue } from "./utils";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../forms/select";
import { Button } from "../shared/button";

export type Error404HandlerProps = {
  className?: string;
  style?: CSSProperties;
  additionalData: Error404AdditionalData;
};

export default function Error404Handler({
  className,
  style,
  additionalData,
}: Error404HandlerProps) {
  /**
   * The workspace-switch forms below submit as native document submissions
   * (`reloadDocument`), for the same reason as the sidebar workspace selector:
   * the whole tenant changes, so the document is rebuilt rather than patched by
   * router revalidation. That means no fetcher state to read — we track the
   * in-flight submission locally so the button can't be double-submitted.
   *
   * @see {@link file://./../layout/sidebar/organization-selector.tsx}
   */
  const [disabled, setDisabled] = useState(false);

  /**
   * The team-member branch lets the user pick which of their workspaces to
   * switch to, and starts with nothing selected. A document submission cannot
   * fail softly the way a fetcher did: the action rejects a missing
   * `organizationId`, and because it is a component-less resource route the
   * browser would replace this page with the raw error response. So the submit
   * stays disabled until a workspace is actually chosen.
   */
  const [selectedOrganizationId, setSelectedOrganizationId] = useState("");

  const content = useMemo(() => {
    switch (additionalData.model) {
      case "asset":
      case "kit":
      case "location":
      case "booking":
      case "audit":
      case "customField": {
        const modelLabel = getModelLabelForEnumValue(additionalData.model);
        const modelLabelsZh: Record<string, string> = {
          asset: "设备",
          kit: "套件",
          location: "位置",
          booking: "预约",
          audit: "盘点",
          customField: "自定义字段",
        };
        const modelLabelZh =
          modelLabelsZh[additionalData.model] ?? modelLabel;

        return (
          <div className="flex flex-col items-center text-center">
            <div className="w-full md:max-w-screen-sm">
              <h2 className="mb-2">
                <span className="capitalize">{modelLabelZh}</span>
                属于其他工作空间。
              </h2>
              <p className="mb-4">
                你尝试查看的{modelLabelZh}属于你所在的另一个工作空间。是否切换到工作空间{" "}
                <span className="font-bold">
                  “{additionalData.organization.organization.name}”
                </span>{" "}
                查看该{modelLabelZh}？
              </p>
              <Form
                action={CHANGE_CURRENT_ORGANIZATION_ACTION}
                method="POST"
                reloadDocument
                onSubmit={() => setDisabled(true)}
              >
                <input
                  type="hidden"
                  name="organizationId"
                  value={additionalData.organization.organization.id}
                />
                <input
                  type="hidden"
                  name="redirectTo"
                  value={additionalData.redirectTo}
                />
                <Button type="submit" disabled={disabled}>
                  切换工作空间
                </Button>
              </Form>
            </div>
          </div>
        );
      }

      /**
       * User can have a teamMember in multiple organizations, so in this case we
       * show a Select to choose from the organization and switch to that.
       **/
      case "teamMember": {
        return (
          <div className="flex flex-col items-center text-center">
            <div className="w-full md:max-w-screen-sm">
              <h2 className="mb-2">
                <span className="capitalize">团队成员</span> 属于其他工作空间。
              </h2>
              <p className="mb-4">
                你尝试查看的团队成员属于你所在的其他工作空间。是否切换到对应工作空间查看？
              </p>
              <Form
                action={CHANGE_CURRENT_ORGANIZATION_ACTION}
                method="POST"
                reloadDocument
                onSubmit={() => setDisabled(true)}
                className="flex flex-col items-center"
              >
                <Select
                  name="organizationId"
                  disabled={disabled}
                  value={selectedOrganizationId}
                  onValueChange={setSelectedOrganizationId}
                >
                  <SelectTrigger className="mb-4 max-w-80 px-3.5 py-2 text-left text-gray-500">
                    <SelectValue placeholder="选择要切换的工作空间" />
                  </SelectTrigger>
                  <SelectContent
                    position="popper"
                    className="w-full min-w-80 overflow-auto p-1"
                    align="start"
                  >
                    {additionalData.organizations.map(({ organization }) => (
                      <SelectItem
                        value={organization.id}
                        key={organization.id}
                        className="px-4 py-2"
                      >
                        {organization.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <input
                  type="hidden"
                  name="redirectTo"
                  value={additionalData.redirectTo}
                />
                <Button
                  type="submit"
                  disabled={disabled || !selectedOrganizationId}
                >
                  切换工作空间
                </Button>
              </Form>
            </div>
          </div>
        );
      }

      default: {
        return null;
      }
    }
  }, [additionalData, disabled, selectedOrganizationId]);

  return (
    <div
      className={tw("flex size-full items-center justify-center", className)}
      style={style}
    >
      <title>{appendToMetaTitle("切换工作空间")}</title>
      {content}
    </div>
  );
}
