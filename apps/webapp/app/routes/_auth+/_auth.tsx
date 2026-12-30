/**
 * 菠萝认证页外壳（基于 shadcn-admin v1.1.0 的 auth-layout 结构改编）。
 * 统一登录、注册、OTP、忘记密码等页面的品牌与布局；认证逻辑仍由各路由
 * 的 loader/action 与 Supabase Auth 负责。
 */
import { Outlet, useMatches } from "react-router";
import { ErrorContent } from "~/components/errors";
import { Card } from "~/components/ui/card";
import { appendToMetaTitle } from "~/utils/append-to-meta-title";
import { SHOW_DESCRIPTIVE_TEXT } from "~/utils/ui-visibility";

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
        "Start your journey with Shelf": "开始使用共享设备系统。",
        "Start your journey with Shelf.": "开始使用共享设备系统。",
      }[data.subHeading] ?? data.subHeading
    : undefined;

  return (
    <main className="relative flex min-h-screen items-center justify-center overflow-hidden bg-[radial-gradient(circle_at_top,#FFF4ED_0%,#FFFFFF_45%,#F9FAFB_100%)] p-4 sm:p-6">
      <div className="pointer-events-none absolute -left-24 -top-24 size-72 rounded-full bg-orange-100/50 blur-3xl" />
      <div className="pointer-events-none absolute -bottom-32 -right-16 size-80 rounded-full bg-amber-100/40 blur-3xl" />

      <div className="relative z-10 w-full max-w-[440px]">
        <div className="mb-6 flex flex-col items-center text-center">
          <h1 className="text-xl font-semibold tracking-wide text-gray-900">
            共享设备系统
          </h1>
        </div>

        <Card className="border-border/70 p-6 shadow-sm sm:p-7">
          <div className="mb-5 space-y-1.5 text-left">
            <h2 className="text-2xl font-semibold tracking-tight text-gray-900">
              {title}
            </h2>
            {SHOW_DESCRIPTIVE_TEXT && subHeading ? (
              <p className="text-sm text-muted-foreground">{subHeading}</p>
            ) : null}
          </div>
          <Outlet />
        </Card>
      </div>
    </main>
  );
}

export const ErrorBoundary = () => <ErrorContent />;
