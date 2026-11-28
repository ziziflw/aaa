import type { FC } from "react";
import SubHeading from "~/components/shared/sub-heading";

export type OtpVerifyMode = "login" | "signup" | "confirm_signup";

export type OtpPageData = Record<
  OtpVerifyMode,
  {
    title: string;
    SubHeading: FC<{ email: string }>;
    buttonTitle: string;
    /** Notice shown after "Send again" succeeds. */
    resentMessage: string;
  }
>;

const CODE_RESENT = "验证码已发送，请查收邮箱。";
const CODE_MAYBE_RESENT =
  "如果该邮箱可以接收验证码，新的验证码已发出，请查收邮箱。";

export const OTP_PAGE_MAP: OtpPageData = {
  login: {
    title: "输入验证码",
    SubHeading: ({ email }) => (
      <SubHeading className="-mt-4 text-center">
        如果 <span className="font-bold text-gray-900">{email}</span>{" "}
        可以登录，我们已经发送了验证码。请输入下方验证码完成登录。
      </SubHeading>
    ),
    buttonTitle: "登录",
    resentMessage: CODE_MAYBE_RESENT,
  },
  signup: {
    title: "创建账户",
    SubHeading: () => (
      <SubHeading className="-mt-4 text-center">
        开始使用菠萝管理共享设备。
      </SubHeading>
    ),
    buttonTitle: "创建账户",
    resentMessage: CODE_RESENT,
  },
  confirm_signup: {
    title: "验证邮箱",
    SubHeading: ({ email }) => (
      <SubHeading className="-mt-4 text-center">
        我们已向 <span className="font-bold text-gray-900">{email}</span>{" "}
        发送验证码。请输入下方验证码完成邮箱验证。
      </SubHeading>
    ),
    buttonTitle: "确认",
    resentMessage: CODE_RESENT,
  },
};

export const DEFAULT_PAGE_DATA: OtpPageData["login"] = {
  title: "邮箱验证码",
  buttonTitle: "继续",
  resentMessage: CODE_MAYBE_RESENT,
  SubHeading: () => (
    <SubHeading className="-mt-4 text-center">请输入验证码以继续</SubHeading>
  ),
};

export function getOtpPageData(mode: OtpVerifyMode) {
  return OTP_PAGE_MAP[mode] ?? DEFAULT_PAGE_DATA;
}
