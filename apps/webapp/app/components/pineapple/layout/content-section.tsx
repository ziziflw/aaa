/**
 * 设置/详情页内容区，移植自 satnaing/shadcn-admin v1.1.0
 * `src/features/settings/components/content-section.tsx`。
 *
 * 保留原页面结构：标题、说明、分隔线、可滚动内容区与最大宽度约束。
 */
import type { ReactNode } from "react";
import { ScrollArea } from "~/components/ui/scroll-area";
import { Separator } from "~/components/ui/separator";
import { SHOW_DESCRIPTIVE_TEXT } from "~/utils/ui-visibility";

interface ContentSectionProps {
  title: string;
  desc: string;
  children: ReactNode;
  /** 宽表单页（新增设备/位置）使用更宽的内容区。 */
  wide?: boolean;
}

export default function ContentSection({
  title,
  desc,
  children,
  wide = false,
}: ContentSectionProps) {
  return (
    <div className="flex flex-1 flex-col">
      <div className="flex-none">
        <h3 className="text-lg font-medium">{title}</h3>
        {SHOW_DESCRIPTIVE_TEXT ? (
          <p className="text-sm text-muted-foreground">{desc}</p>
        ) : null}
      </div>
      <Separator className="my-4 flex-none" />
      <ScrollArea className="faded-bottom -mx-4 flex-1 scroll-smooth px-4 md:pb-16">
        <div
          className={
            wide
              ? "mx-auto w-full px-1.5 lg:max-w-4xl"
              : "-mx-1 px-1.5 lg:max-w-3xl"
          }
        >
          {children}
        </div>
      </ScrollArea>
    </div>
  );
}
