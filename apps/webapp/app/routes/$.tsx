import { Button } from "~/components/shared/button";
import { appendToMetaTitle } from "~/utils/append-to-meta-title";

export const meta = () => [{ title: appendToMetaTitle("页面不存在") }];

export default function LayoutSplat() {
  return (
    <div className="flex size-full h-dvh items-center justify-center bg-[radial-gradient(circle_at_top,#FFF4ED_0%,#FFFFFF_60%)]">
      <div className="flex flex-col items-center px-6 text-center">
        <p className="mb-2 text-sm font-semibold tracking-wide text-primary">
          共享设备系统
        </p>
        <h2 className="mb-2 text-2xl font-semibold text-gray-900">页面不存在</h2>
        <p className="max-w-[550px] text-sm text-muted-foreground">
          你访问的页面可能已移动、删除，或链接地址有误。
        </p>
        <div className="mt-8 flex gap-3">
          <Button to="/" variant="secondary" icon="home">
            返回首页
          </Button>
        </div>
      </div>
    </div>
  );
}
