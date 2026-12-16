import { Close } from "@radix-ui/react-dialog";
import type { LucideIcon } from "lucide-react";
import { ArrowLeft, ArrowRight, ClockIcon, InfoIcon } from "lucide-react";
import { useBookingSettings } from "~/hooks/use-booking-settings";
import { useRoleAccess } from "~/hooks/use-role-access";
import { roleReservesAsRequest } from "~/utils/bookings";
import { tw } from "~/utils/tw";
import { XIcon } from "../icons/library";
import { Button } from "../shared/button";
import { Sheet, SheetContent, SheetTrigger } from "../shared/sheet";

type BookingProcessSidebarProps = {
  className?: string;
};

type ProcessItem = {
  /** Stable id used as React key when rendering the list. */
  id: string;
  icon: LucideIcon;
  title: string;
  description: string;
  iconClassName: string;
};

const ITEMS: Array<ProcessItem> = [
  {
    id: "submit-request",
    icon: ClockIcon,
    title: "提交申请",
    description: `填写必填信息并选择需要的设备，点击「申请预约」提交申请。`,
    iconClassName: "bg-blue-100 text-blue-500",
  },
  {
    id: "admin-review",
    icon: InfoIcon,
    title: "审核",
    description:
      "你的借用会显示为已预约，但如果与其他借用冲突，管理员或负责人可以随时将它退回草稿或取消。",
    iconClassName: "bg-warning-100 text-warning-500",
  },
  {
    id: "check-out",
    icon: ArrowRight,
    title: "借出",
    description:
      "在借用开始日，管理员或负责人会代你办理借出。借用期间设备由你负责。",
    iconClassName: "bg-violet-100 text-violet-500",
  },
  {
    id: "check-in",
    icon: ArrowLeft,
    title: "归还",
    description:
      "借用结束时，把设备交还给管理员或负责人办理归还。",
    iconClassName: "bg-indigo-100 text-indigo-500",
  },
];

/**
 * Copy for the Admin Review step when the workspace requires explicit
 * approval: the reservation is a REQUEST until staff approve it, and the
 * user is told by email either way, so the sidebar must describe that, not
 * the softer review-at-will flow.
 */
const ADMIN_REVIEW_WITH_APPROVAL =
  "在管理员或负责人审批通过前，你的借用只是一份申请。审批通过或被退回草稿待修改时，你都会收到邮件。审批通过前任何人都不能借出。";

export default function BookingProcessSidebar({
  className,
}: BookingProcessSidebarProps) {
  // The viewer's own switch: with only the other role's switch on, their
  // reservation is final and the softer review copy is the true one.
  const requireBookingApproval = roleReservesAsRequest({
    approvalSetting: useRoleAccess().policy.bookings.approvalSetting,
    settings: useBookingSettings(),
  });

  const items = ITEMS.map((item) =>
    item.id === "admin-review" && requireBookingApproval
      ? { ...item, description: ADMIN_REVIEW_WITH_APPROVAL }
      : item
  );

  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button type="button" variant="block-link-gray" className={"mt-0"}>
          <div className="flex items-center gap-2">
            <InfoIcon className="size-4" />
            借用流程说明
          </div>
        </Button>
      </SheetTrigger>

      <SheetContent
        hideCloseButton
        className={tw("border-l-0 bg-white p-0", className)}
      >
        <div className="flex items-center justify-between bg-blue-500 p-4 text-white">
          <div className="flex items-center gap-2 text-lg font-bold">
            <InfoIcon className="size-4" />
            借用流程
          </div>

          <Close className="opacity-70 transition-opacity hover:opacity-100">
            <XIcon className="size-4" />
            <span className="sr-only">关闭</span>
          </Close>
        </div>

        <div className="p-4">
          <p className="mb-8 border-b-2 border-blue-500 bg-blue-50 p-2 text-blue-500">
            {requireBookingApproval
              ? "普通成员创建的借用需要审批，若与其他借用冲突可随时取消。"
              : "普通成员创建的借用若与其他借用冲突可随时取消。"}{" "}
            设备的借出与归还由管理员或负责人办理。
          </p>

          <div className="mb-8 flex flex-col gap-4">
            {items.map((item, i) => (
              <div key={item.id} className="flex items-start gap-4">
                <div
                  className={tw(
                    "flex items-center justify-center rounded-full p-4",
                    item.iconClassName
                  )}
                >
                  {}
                  <item.icon className="size-5" />
                </div>

                <div>
                  <h3 className="mb-1">
                    {i + 1}. {item.title}
                  </h3>
                  <p>{item.description}</p>
                </div>
              </div>
            ))}
          </div>

          <div className="rounded-md bg-gray-50 p-4">
            <h3 className="mb-1">重要说明</h3>

            <ul className="list-inside list-disc">
              <li>设备需以借出时的状态归还。</li>
              <li>如需修改借用结束日期，请在结束日期前联系管理员或负责人。</li>
              <li>管理员或负责人会根据设备可用情况与优先级做出最终审批决定。</li>
            </ul>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
