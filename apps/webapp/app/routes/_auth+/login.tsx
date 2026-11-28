import type {
  ActionFunctionArgs,
  LoaderFunctionArgs,
  MetaFunction,
} from "react-router";
import {
  data,
  redirect,
  Link,
  useActionData,
  useLoaderData,
  useNavigation,
} from "react-router";
import { Label } from "~/components/ui/label";
import { Input as UiInput } from "~/components/ui/input";
import { Button as UiButton } from "~/components/ui/button";

import { useZorm } from "react-zorm";
import { z } from "zod";
import { Form } from "~/components/custom-form";

import Input from "~/components/forms/input";
import PasswordInput from "~/components/forms/password-input";
import { Button } from "~/components/shared/button";
import { config } from "~/config/shelf.config";
import { useSearchParams } from "~/hooks/search-params";
import { useAutoFocus } from "~/hooks/use-auto-focus";
import { ContinueWithEmailForm } from "~/modules/auth/components/continue-with-email-form";
import {
  INVALID_CREDENTIALS_MESSAGE,
  signInWithEmail,
} from "~/modules/auth/service.server";
import { isSsoDomainEmail } from "~/modules/auth/sso-enforcement.server";

import {
  getSelectedOrganization,
  setSelectedOrganizationIdCookie,
} from "~/modules/organization/context.server";
import { appendToMetaTitle } from "~/utils/append-to-meta-title";
import { getClientIpFromHeaders } from "~/utils/client-ip.server";
import { expireListPreferenceCookies, setCookie } from "~/utils/cookies.server";
import {
  ShelfError,
  isLikeShelfError,
  isZodValidationError,
  makeShelfError,
  notAllowedMethod,
} from "~/utils/error";
import { isFormProcessing } from "~/utils/form";
import {
  payload,
  error,
  getActionMethod,
  parseData,
  safeRedirect,
} from "~/utils/http.server";
import { validEmail } from "~/utils/misc";

export function loader({ context }: LoaderFunctionArgs) {
  const title = "登录";
  const subHeading = "欢迎回来，请输入账号信息登录。";
  const { disableSignup, disableSSO } = config;

  if (context.isAuthenticated) {
    return redirect("/");
  }

  return data(payload({ title, subHeading, disableSignup, disableSSO }));
}

const LoginFormSchema = z.object({
  email: z
    .string()
    .transform((email) => email.toLowerCase())
    .refine(validEmail, () => ({
      message: "Please enter a valid email",
    })),
  password: z.string().min(8, "Password is too short. Minimum 8 characters."),
  redirectTo: z.string().optional(),
});

export async function action({ context, request }: ActionFunctionArgs) {
  /**
   * Set when a wrong email/password pair was typed for an address on a domain
   * configured for SSO. It depends only on the domain, never on the account, so
   * it is the same for every address on that domain whether or not it exists.
   */
  let ssoDomainHint = false;

  try {
    const method = getActionMethod(request);

    switch (method) {
      case "POST": {
        // Guard against bots sending non-form content types
        const contentType = request.headers.get("content-type") || "";
        if (
          !contentType.includes("application/x-www-form-urlencoded") &&
          !contentType.includes("multipart/form-data")
        ) {
          return data(
            error(
              new ShelfError({
                cause: null,
                message: "Invalid request",
                label: "Request validation",
                shouldBeCaptured: false,
                status: 400,
              }),
              false
            ),
            { status: 400 }
          );
        }

        let formData: FormData;
        try {
          formData = await request.formData();
        } catch (cause) {
          return data(
            error(
              new ShelfError({
                cause,
                message: "Invalid request body",
                label: "Request validation",
                shouldBeCaptured: false,
                status: 400,
              }),
              false
            ),
            { status: 400 }
          );
        }

        const { email, password, redirectTo } = parseData(
          formData,
          LoginFormSchema,
          { shouldBeCaptured: false }
        );

        let authSession: Awaited<ReturnType<typeof signInWithEmail>>;
        try {
          authSession = await signInWithEmail(email, password, {
            clientIp: getClientIpFromHeaders(request.headers),
          });
        } catch (cause) {
          if (
            isLikeShelfError(cause) &&
            cause.message === INVALID_CREDENTIALS_MESSAGE
          ) {
            // The hint is a courtesy: a failed domain lookup must not replace
            // the sign-in error the person actually needs to see.
            ssoDomainHint = await isSsoDomainEmail(email).catch(() => false);
          }
          throw cause;
        }

        if (!authSession) {
          return redirect(`/otp?email=${encodeURIComponent(email)}&mode=login`);
        }
        const { userId } = authSession;

        /**
         * The only reason we need to do this is because of the initial login
         * Theoretically, the user should always have a selected organization cookie as soon as they login for the first time
         * However we do this check to make sure they are still part of that organization
         */
        const { organizationId } = await getSelectedOrganization({
          userId,
          request,
        });

        // Set the auth session and redirect to the role's landing page
        context.setSession(authSession);

        return redirect(safeRedirect(redirectTo || "/"), {
          headers: [
            ...(await expireListPreferenceCookies(request, {
              event: "sign-in",
            })),
            setCookie(await setSelectedOrganizationIdCookie(organizationId)),
          ],
        });
      }
    }

    throw notAllowedMethod(method);
  } catch (cause) {
    const reason = makeShelfError(
      cause,
      undefined,
      isLikeShelfError(cause)
        ? cause.shouldBeCaptured
        : !isZodValidationError(cause)
    );
    return data({ ...error(reason), ssoDomainHint }, { status: reason.status });
  }
}

export const meta: MetaFunction<typeof loader> = ({ data }) => [
  { title: data ? appendToMetaTitle(data.title) : "" },
];

export default function IndexLoginForm() {
  const { disableSignup, disableSSO } = useLoaderData<typeof loader>();
  const zo = useZorm("NewQuestionWizardScreen", LoginFormSchema);
  const [searchParams] = useSearchParams();
  const redirectTo = searchParams.get("redirectTo") ?? undefined;
  const acceptedInvite = searchParams.get("acceptedInvite");
  const passwordReset = searchParams.get("password_reset");
  const ssoRequired = searchParams.get("sso_required");
  const loggedOut = searchParams.get("logged_out");
  const data = useActionData<typeof action>();
  const ssoDomainHint = Boolean(
    data && "ssoDomainHint" in data && data.ssoDomainHint
  );
  const navigation = useNavigation();
  const disabled = isFormProcessing(navigation.state);
  const emailInputRef = useAutoFocus<HTMLInputElement>();

  const feedback = [
    acceptedInvite
      ? "已接受工作空间邀请，请登录查看新的工作空间。"
      : null,
    passwordReset ? "密码已重置，请使用新密码登录。" : null,
    ssoRequired ? "该邮箱使用单点登录，请改用 SSO 登录。" : null,
    loggedOut && !ssoRequired ? "你已退出登录，请重新登录。" : null,
  ].filter(Boolean) as string[];

  return (
    <div className="w-full">
      {feedback.map((message) => (
        <p
          key={message}
          role="status"
          className="mb-4 rounded-md bg-orange-50 px-3 py-2 text-sm text-orange-700"
        >
          {message}
        </p>
      ))}

      <Form ref={zo.ref} method="post" replace className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="login-email">邮箱</Label>
          <UiInput
            ref={emailInputRef}
            id="login-email"
            data-test-id="email"
            name={zo.fields.email()}
            type="email"
            autoComplete="username"
            placeholder="you@example.com"
            required
            disabled={disabled}
          />
          {zo.errors.email()?.message || data?.error.message ? (
            <p className="text-xs text-red-600">
              {zo.errors.email()?.message || data?.error.message}
            </p>
          ) : null}
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <Label htmlFor="login-password">密码</Label>
            <Link
              to={{
                pathname: "/forgot-password",
                search: searchParams.toString(),
              }}
              className="text-xs font-medium text-primary hover:underline"
            >
              忘记密码？
            </Link>
          </div>
          <UiInput
            id="login-password"
            data-test-id="password"
            name={zo.fields.password()}
            type="password"
            autoComplete="current-password"
            placeholder="请输入密码"
            disabled={disabled}
          />
          {zo.errors.password()?.message ? (
            <p className="text-xs text-red-600">
              {zo.errors.password()?.message}
            </p>
          ) : null}
        </div>

        <input type="hidden" name={zo.fields.redirectTo()} value={redirectTo} />

        {ssoDomainHint ? (
          <p className="rounded-md bg-gray-50 px-3 py-2 text-xs text-gray-600">
            若你的组织使用单点登录，请使用{" "}
            <Link to="/sso-login" className="text-primary underline">
              SSO 登录
            </Link>
            。
          </p>
        ) : null}

        <UiButton
          className="w-full"
          type="submit"
          data-test-id="login"
          disabled={disabled}
        >
          {disabled ? "登录中…" : "登录"}
        </UiButton>
      </Form>

      <div className="relative my-5">
        <div className="absolute inset-0 flex items-center">
          <span className="w-full border-t" />
        </div>
        <div className="relative flex justify-center text-xs">
          <span className="bg-card px-2 text-muted-foreground">
            或使用邮箱验证码
          </span>
        </div>
      </div>

      <ContinueWithEmailForm mode="login" />

      {!disableSSO ? (
        <p className="mt-4 text-center text-sm text-muted-foreground">
          <Link to="/sso-login" className="text-primary hover:underline">
            使用单点登录（SSO）
          </Link>
        </p>
      ) : null}

      {disableSignup ? null : (
        <p className="mt-4 text-center text-sm text-muted-foreground">
          还没有账户？{" "}
          <Link
            to={{ pathname: "/join", search: searchParams.toString() }}
            data-test-id="signupButton"
            className="font-medium text-primary hover:underline"
          >
            注册
          </Link>
        </p>
      )}
    </div>
  );
}
