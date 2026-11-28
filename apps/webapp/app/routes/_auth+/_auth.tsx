/**
 * 菠萝认证页外壳（基于 shadcn-admin v1.1.0 的 auth-layout 结构改编）。
 * 统一登录、注册、OTP、忘记密码等页面的品牌与布局；认证逻辑仍由各路由
 * 的 loader/action 与 Supabase Auth 负责。
 */
import { Link, Outlet, useMatches } from "react-router";
import { ErrorContent } from "~/components/errors";
import { Card } from "~/components/ui/card";
import { appendToMetaTitle } from "~/utils/append-to-meta-title";

export const loader = () => null;

export const meta = () => [{ title: appendToMetaTitle("登录") }];

const AUTH_TITLES: Record<string, string> = {
  Login: "登录",
  "Log in": "登录",
  "Create an account": "创建账户",
  "Set up your account": "完善账户信息",
  "Reset password": "重置密码",
  "Forgot password": "忘记密码",
  "Verify your email": "验证邮箱",
  "Check your email": "查收验证码",
};

export default function App() {
  const matches = useMatches();
  const data = matches[matches.length - 1].data as {
    title?: string;
    subHeading?: string;
  };
  const title = data?.title ? AUTH_TITLES[data.title] ?? data.title : "欢迎回来";
  const subHeading = data?.subHeading
    ? {
        "Welcome back! Enter your details below to log in.":
          "欢迎回来，请输入账号信息登录。",
        "Start your journey with Shelf": "开始使用菠萝管理共享设备。",
        "Start your journey with Shelf.": "开始使用菠萝管理共享设备。",
      }[data.subHeading] ?? data.subHeading
    : undefined;

  return (
    <main className="relative flex min-h-screen items-center justify-center overflow-hidden bg-[radial-gradient(circle_at_top,#FFF4ED_0%,#FFFFFF_45%,#F9FAFB_100%)] p-4 sm:p-6">
      <div className="pointer-events-none absolute -left-24 -top-24 size-72 rounded-full bg-orange-100/50 blur-3xl" />
      <div className="pointer-events-none absolute -bottom-32 -right-16 size-80 rounded-full bg-amber-100/40 blur-3xl" />

      <div className="relative z-10 w-full max-w-[440px]">
        <div className="mb-6 flex flex-col items-center text-center">
          <Link
            to="/"
            reloadDocument
            className="mb-3 grid size-16 place-items-center rounded-2xl border border-orange-100 bg-white shadow-sm"
            aria-label="菠萝首页"
          >
            <img
              src="/static/images/pineapple.svg"
              alt="菠萝"
              width={48}
              height={48}
              className="size-12 object-contain"
            />
          </Link>
          <h1 className="text-xl font-semibold tracking-wide text-gray-900">
            菠萝
          </h1>
          <p className="mt-0.5 text-xs text-muted-foreground">
            共享设备预约与借还管理系统
          </p>
        </div>

        <Card className="border-border/70 p-6 shadow-sm sm:p-7">
          <div className="mb-5 space-y-1.5 text-left">
            <h2 className="text-2xl font-semibold tracking-tight text-gray-900">
              {title}
            </h2>
            {subHeading ? (
              <p className="text-sm text-muted-foreground">{subHeading}</p>
            ) : null}
          </div>
          <Outlet />
        </Card>

        <p className="mt-6 text-center text-xs text-muted-foreground">
          本地部署 · 数据保存在当前工作空间
        </p>
      </div>
    </main>
  );
}

export const ErrorBoundary = () => <ErrorContent />;
