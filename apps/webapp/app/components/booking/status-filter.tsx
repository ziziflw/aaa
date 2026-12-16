import { useNavigation } from "react-router";
import { useSearchParams } from "~/hooks/search-params";
import { isFormProcessing } from "~/utils/form";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../forms/select";

/** 状态筛选的显示文案；未知值回退到原枚举。 */
const STATUS_FILTER_LABELS_ZH: Record<string, string> = {
  ALL: "全部",
  DRAFT: "草稿",
  RESERVED: "已预约",
  ONGOING: "借用中",
  OVERDUE: "已超期",
  COMPLETE: "已完成",
  CANCELLED: "已取消",
  EXPIRED: "已过期",
  PENDING_APPROVAL: "待审批",
  PENDING: "待处理",
  ACTIVE: "进行中",
  COMPLETED: "已完成",
  MISSING: "缺失",
  FOUND: "已找到",
  UNEXPECTED: "计划外",
  AVAILABLE: "可借出",
  CHECKED_OUT: "已借出",
  IN_CUSTODY: "保管中",
  PARTIAL_CUSTODY: "部分保管",
  ARCHIVED: "已归档",
};

// Base props that are always available
type BaseStatusFilterProps = {
  statusItems: Record<string, string>;
  name?: string;
};

// When defaultValue is provided, onValueChange is required
type StatusFilterWithCustomDefault = BaseStatusFilterProps & {
  defaultValue: string;
  onValueChange: (value: string) => void;
};

// When defaultValue is not provided, onValueChange is optional (uses internal handler)
type StatusFilterWithDefaultBehavior = BaseStatusFilterProps & {
  defaultValue?: never;
  onValueChange?: never;
};

// Union type for the component props
type StatusFilterProps =
  | StatusFilterWithCustomDefault
  | StatusFilterWithDefaultBehavior;

export function StatusFilter(props: StatusFilterProps) {
  const { statusItems, name = "status", defaultValue, onValueChange } = props;
  const navigation = useNavigation();
  const disabled = isFormProcessing(navigation.state);
  const [searchParams, setSearchParams] = useSearchParams();
  const status = searchParams.get(name);

  function localHandleValueChange(value: string) {
    setSearchParams((prev) => {
      /** If the value is "ALL", we just remove the param */
      if (value === "ALL") {
        prev.delete(name);
      } else {
        prev.set(name, value);
      }
      /**
       * Reset pagination when the filter changes — otherwise a stale `page`
       * offset can land on an empty page (e.g. switching to a filter whose
       * results all fit on page 1). Mirrors the search and per-page controls.
       */
      prev.delete("page");
      return prev;
    });
  }

  // Use custom handler if provided, otherwise use local handler
  const handleValueChange = onValueChange || localHandleValueChange;

  // Use custom default if provided, otherwise use "ALL"
  const effectiveDefaultValue = defaultValue || "ALL";

  return (
    <div className="w-full md:w-auto">
      <Select
        name={name}
        defaultValue={status ? status : effectiveDefaultValue}
        onValueChange={handleValueChange}
        disabled={disabled}
      >
        <SelectTrigger
          aria-label="按状态筛选"
          className="mt-2 px-3.5 py-2 text-left text-base text-gray-500 md:mt-0 md:max-w-fit"
        >
          <SelectValue placeholder="按状态筛选" />
        </SelectTrigger>
        <SelectContent
          position="popper"
          className="w-full min-w-[300px] p-0"
          align="start"
        >
          <div className=" max-h-[320px] overflow-auto">
            {["ALL", ...Object.values(statusItems)].map((value) => (
              <SelectItem
                value={value}
                key={value}
                className="rounded-none border-b border-gray-200 px-6 py-4 pr-[5px]"
              >
                <span className="mr-4 block text-[14px] lowercase text-gray-700 first-letter:uppercase">
                  {STATUS_FILTER_LABELS_ZH[value] ?? value.split("_").join(" ")}
                </span>
              </SelectItem>
            ))}
          </div>
        </SelectContent>
      </Select>
    </div>
  );
}
