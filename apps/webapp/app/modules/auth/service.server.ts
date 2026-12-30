import {
  AuthError,
  isAuthApiError,
  isAuthRetryableFetchError,
} from "@supabase/supabase-js";
import type { AuthSession } from "@server/session";
import { config } from "~/config/shelf.config";
import { db } from "~/database/db.server";
import { getSupabaseAdmin } from "~/integrations/supabase/client";

import type { ErrorLabel } from "~/utils/error";
import { isLikeShelfError, ShelfError } from "~/utils/error";
import { Logger } from "~/utils/logger";
import { mapAuthSession } from "./mappers.server";
import {
  createSsoRequiredError,
  getLegacyLoginDecision,
  getLegacyLoginDecisionForUser,
} from "./sso-enforcement.server";
import type {
  LegacyLoginDecision,
  LegacyLoginRefusalReason,
} from "./sso-enforcement.server";

const label: ErrorLabel = "Auth";

export type VisitorIp = { clientIp?: string | null };

export const INVALID_CREDENTIALS_MESSAGE = "邮箱或密码错误";

export const INVALID_OTP_MESSAGE = "验证码已过期或无效";

function createInvalidOtpError(cause: unknown, email: string): ShelfError {
  return new ShelfError({
    cause,
    message: INVALID_OTP_MESSAGE,
    label,
    shouldBeCaptured: false,
    additionalData: { email },
  });
}

export async function revokeSession(accessToken: string): Promise<void> {
  try {
    const { error } = await getSupabaseAdmin().auth.admin.signOut(
      accessToken,
      "local"
    );
    if (error) {
      throw error;
    }
  } catch (cause) {
    Logger.error(
      new ShelfError({
        cause,
        message:
          "Failed to revoke a session opened by a refused or failed sign-in. The tokens were not returned to the client.",
        label,
      })
    );
  }
}

export async function revokeAllSessions(accessToken: string): Promise<void> {
  try {
    const { error } = await getSupabaseAdmin().auth.admin.signOut(
      accessToken,
      "global"
    );
    if (error) {
      throw error;
    }
  } catch (cause) {
    Logger.error(
      new ShelfError({
        cause,
        message:
          "Failed to revoke the sessions of an account that must sign in with SSO.",
        label,
      })
    );
  }
}

export async function endAllSessionsForUser(userId: string): Promise<number> {
  try {
    return await db.$executeRaw`
      DELETE FROM auth.sessions
      WHERE user_id = ${userId}::uuid
    `;
  } catch (cause) {
    throw new ShelfError({
      cause,
      message: "Something went wrong while logging out the user.",
      additionalData: { userId },
      label,
    });
  }
}

export async function endSessionByRefreshToken(
  refreshToken: string
): Promise<void> {
  try {
    await db.$executeRaw`
      DELETE FROM auth.sessions
      WHERE id IN (
        SELECT session_id FROM auth.refresh_tokens
        WHERE token = ${refreshToken}
      )
    `;
  } catch (cause) {
    Logger.error(
      new ShelfError({
        cause,
        message: "Failed to end the session on sign-out.",
        label,
      })
    );
  }
}

export async function refuseAuthenticatedLegacySession(
  authSession: Pick<AuthSession, "email" | "accessToken"> & {
    userId?: string;
  }
): Promise<LegacyLoginRefusalReason | null> {
  const { email, accessToken, userId } = authSession;
  let decision: LegacyLoginDecision;
  try {
    decision = userId
      ? await getLegacyLoginDecisionForUser({ userId, email })
      : await getLegacyLoginDecision(email);
  } catch (cause) {
    await revokeSession(accessToken);
    throw new ShelfError({
      cause,
      message:
        "Something went wrong. Please try again later or contact support.",
      label,
    });
  }

  if (decision.allowed) return null;

  await revokeSession(accessToken);
  return decision.reason;
}

export async function createEmailAuthAccount(email: string, password: string) {
  try {
    const { data, error } = await getSupabaseAdmin().auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    });

    if (error) {
      throw error;
    }

    const { user } = data;

    return user;
  } catch (cause) {
    throw new ShelfError({
      cause,
      message: "Failed to create email auth account",
      additionalData: { email },
      label,
    });
  }
}

export async function confirmExistingAuthAccount(
  email: string,
  password: string
) {
  try {
    const result = await db.$queryRaw<{ id: string }[]>`
      SELECT id FROM auth.users
      WHERE email = ${email.toLowerCase()}
      LIMIT 1
    `;

    if (result.length === 0) {
      return null;
    }

    const { data, error } = await getSupabaseAdmin().auth.admin.updateUserById(
      result[0].id,
      {
        email_confirm: true,
        password,
      }
    );

    if (error) {
      throw error;
    }

    return data.user;
  } catch (cause) {
    throw new ShelfError({
      cause,
      message: "Failed to confirm existing auth account",
      additionalData: { email },
      label,
    });
  }
}

export async function signUpWithEmailPass(
  email: string,
  password: string,
  { clientIp }: VisitorIp = {}
) {
  try {
    const { data, error } = await getSupabaseAdmin({ clientIp }).auth.signUp({
      email: email,
      password: password,
      options: {
        data: {
          signup_method: "email-password",
        },
      },
    });

    if (error) {
      throw error;
    }

    const { user } = data;

    if (!user) {
      throw new ShelfError({
        cause: null,
        message: "The user returned by Supabase is null",
        label,
      });
    }

    return user;
  } catch (cause) {
    const isRateLimitError =
      isAuthApiError(cause) &&
      (cause.status === 429 ||
        cause.message.includes("request this after 5 seconds"));
    const isTransientFetchError = isAuthRetryableFetchError(cause);
    const isDatabaseError =
      isAuthApiError(cause) && cause.message.includes("Database error");
    const message = isRateLimitError
      ? "You're trying too fast. Please wait a few seconds and try again."
      : "Something went wrong, refresh page and try to signup again.";
    throw new ShelfError({
      cause,
      message,
      additionalData: { email },
      label,
      shouldBeCaptured: !(
        isRateLimitError ||
        isTransientFetchError ||
        isDatabaseError
      ),
    });
  }
}

export async function resendVerificationEmail(
  email: string,
  { clientIp }: VisitorIp = {}
) {
  try {
    const { error } = await getSupabaseAdmin({ clientIp }).auth.resend({
      type: "signup",
      email,
    });

    if (error) {
      throw error;
    }
  } catch (cause) {
    const errorCode =
      typeof cause === "object" && cause !== null && "code" in cause
        ? (cause as { code: unknown }).code
        : undefined;
    const isRateLimitError = errorCode === "over_email_send_rate_limit";
    throw new ShelfError({
      cause,
      message:
        "Something went wrong while resending the verification email. Please try again later or contact support.",
      additionalData: { email },
      label,
      shouldBeCaptured: !isRateLimitError,
    });
  }
}

export async function signInWithEmail(
  email: string,
  password: string,
  { clientIp }: VisitorIp = {}
) {
  let authSession: AuthSession;
  try {
    const { data, error } = await getSupabaseAdmin({
      clientIp,
    }).auth.signInWithPassword({
      email,
      password,
    });

    if (error?.message === "Email not confirmed") {
      return null;
    }

    if (error) {
      throw error;
    }

    const { session } = data;

    authSession = mapAuthSession(session);
  } catch (cause) {
    const isInvalidCredentials =
      isAuthApiError(cause) && cause.message === "Invalid login credentials";
    const isTransientFetchError = isAuthRetryableFetchError(cause);
    const isDatabaseError =
      isAuthApiError(cause) && cause.message.includes("Database error");
    const isRateLimitError = isAuthApiError(cause) && cause.status === 429;

    const message = isInvalidCredentials
      ? INVALID_CREDENTIALS_MESSAGE
      : "Something went wrong. Please try again later or contact support.";

    throw new ShelfError({
      cause,
      message,
      label,
      shouldBeCaptured: !(
        isInvalidCredentials ||
        isTransientFetchError ||
        isDatabaseError ||
        isRateLimitError
      ),
    });
  }

  const refusal = await refuseAuthenticatedLegacySession(authSession);
  if (refusal) {
    throw createSsoRequiredError(refusal);
  }

  return authSession;
}

function isNoAccountForCodeError(error: AuthError): boolean {
  return (
    isAuthApiError(error) &&
    (error.code === "otp_disabled" || error.code === "signup_disabled")
  );
}

export async function sendOTP(email: string, { clientIp }: VisitorIp = {}) {
  try {
    const decision = await getLegacyLoginDecision(email);
    if (!decision.allowed) return;

    const { error } = await getSupabaseAdmin({ clientIp }).auth.signInWithOtp({
      email,
      options: {
        shouldCreateUser: !config.disableSignup,
      },
    });

    if (error) {
      if (isNoAccountForCodeError(error)) {
        Logger.info(
          `OTP not sent: no account for the address (${error.code}: ${error.message})`
        );
        return;
      }
      throw error;
    }
  } catch (cause) {
    const errorCode =
      typeof cause === "object" && cause !== null && "code" in cause
        ? (cause as { code: unknown }).code
        : undefined;
    const isRateLimitError =
      errorCode === "over_email_send_rate_limit" ||
      (isAuthApiError(cause) && cause.status === 429);
    const isTransientFetchError = isAuthRetryableFetchError(cause);
    const isDatabaseError =
      isAuthApiError(cause) && cause.message.includes("Database error");
    const inheritedShouldBeCaptured = isLikeShelfError(cause)
      ? cause.shouldBeCaptured
      : undefined;

    const fallbackMessage =
      "Something went wrong while sending the OTP. Please try again later or contact support.";

    const hasUsableMessage =
      (cause instanceof AuthError || isLikeShelfError(cause)) &&
      cause.message &&
      cause.message !== "{}" &&
      !cause.message.startsWith("{");

    throw new ShelfError({
      cause,
      message: hasUsableMessage ? cause.message : fallbackMessage,
      additionalData: { email },
      label,
      shouldBeCaptured:
        inheritedShouldBeCaptured === false
          ? false
          : !(isRateLimitError || isTransientFetchError || isDatabaseError),
    });
  }
}

export async function sendResetPasswordLink(
  email: string,
  { clientIp }: VisitorIp = {}
) {
  try {
    const decision = await getLegacyLoginDecision(email);
    if (!decision.allowed) return;

    await getSupabaseAdmin({ clientIp }).auth.resetPasswordForEmail(email);
  } catch (cause) {
    throw new ShelfError({
      cause,
      message:
        "Something went wrong while sending the reset password link. Please try again later or contact support.",
      additionalData: { email },
      label,
    });
  }
}

export async function updateAccountPassword(
  id: string,
  password: string,
  accessToken?: string | undefined
) {
  try {
    const user = await db.user.findFirst({
      where: { id },
      select: {
        sso: true,
      },
    });
    if (user?.sso) {
      throw new ShelfError({
        cause: null,
        message: "You cannot update the password of an SSO user.",
        label,
      });
    }

    if (accessToken) {
      try {
        const { error: signOutError } =
          await getSupabaseAdmin().auth.admin.signOut(accessToken, "others");
        if (signOutError) {
          throw signOutError;
        }
      } catch (cause) {
        Logger.error(
          new ShelfError({
            cause,
            message:
              "Failed to revoke other sessions before a password change. The password update still revokes all sessions on current GoTrue, but this defense-in-depth layer did not run — investigate if this recurs.",
            additionalData: { id },
            label,
            shouldBeCaptured: true,
          })
        );
      }
    }

    const { error } = await getSupabaseAdmin().auth.admin.updateUserById(id, {
      password,
    });

    if (error) {
      throw error;
    }
  } catch (cause) {
    if (isLikeShelfError(cause)) {
      throw cause;
    }

    throw new ShelfError({
      cause,
      message:
        "Something went wrong while updating the password. Please try again later or contact support.",
      additionalData: { id },
      label,
    });
  }
}

export async function deleteAuthAccount(userId: string) {
  try {
    const { error } = await getSupabaseAdmin().auth.admin.deleteUser(userId);

    if (error) {
      throw error;
    }
  } catch (cause) {
    Logger.error(
      new ShelfError({
        cause,
        message:
          "Something went wrong while deleting the auth account. Please manually delete the user account in the Supabase dashboard.",
        additionalData: { userId },
        label,
      })
    );
  }
}

export async function getAuthUserById(userId: string) {
  try {
    const { data, error } =
      await getSupabaseAdmin().auth.admin.getUserById(userId);

    if (error) {
      throw error;
    }

    const { user } = data;

    return user;
  } catch (cause) {
    throw new ShelfError({
      cause,
      message:
        "Something went wrong while getting the auth user by id. Please try again later or contact support.",
      additionalData: { userId },
      label,
    });
  }
}

export async function getAuthResponseByAccessToken(accessToken: string) {
  try {
    return await getSupabaseAdmin().auth.getUser(accessToken);
  } catch (cause) {
    throw new ShelfError({
      cause,
      message:
        "Something went wrong while getting the auth response by access token. Please try again later or contact support.",
      label,
    });
  }
}

export async function validateSession(token: string, userId: string) {
  try {
    const result = await db.$queryRaw<{ id: string; revoked: boolean }[]>`
      SELECT id, revoked FROM auth.refresh_tokens
      WHERE token = ${token}
      AND user_id::text = ${userId}
      AND revoked = false
      LIMIT 1
    `;

    if (result.length === 0) {
      Logger.error(
        new ShelfError({
          cause: null,
          message: "Refresh token is invalid or has been revoked",
          label,
          shouldBeCaptured: false,
        })
      );
    }
    return result.length > 0;
  } catch (_err) {
    Logger.error(
      new ShelfError({
        cause: null,
        message: "Something went wrong while validating the session",
        label,
        shouldBeCaptured: false,
      })
    );
    return false;
  }
}

export async function refreshAccessToken(
  refreshToken?: string,
  { clientIp }: VisitorIp = {}
): Promise<AuthSession> {
  try {
    if (!refreshToken) {
      throw new ShelfError({
        cause: null,
        message: "Refresh token is required",
        label,
      });
    }

    const { data, error } = await getSupabaseAdmin({
      clientIp,
    }).auth.refreshSession({
      refresh_token: refreshToken,
    });

    if (error) {
      throw error;
    }

    const { session } = data;

    if (!session) {
      throw new ShelfError({
        cause: null,
        message: "The session returned by Supabase is null",
        label,
      });
    }

    return mapAuthSession(session);
  } catch (cause) {
    throw new ShelfError({
      cause,
      message:
        "Unable to refresh access token. Please try again. If the issue persists, contact support",
      label,
    });
  }
}

export async function verifyAuthSession(authSession: AuthSession) {
  try {
    const authAccount = await getAuthResponseByAccessToken(
      authSession.accessToken
    );

    return Boolean(authAccount);
  } catch (cause) {
    throw new ShelfError({
      cause,
      message:
        "Something went wrong while verifying the auth session. Please try again later or contact support.",
      label,
    });
  }
}

export async function verifyOtpAndSignin(
  email: string,
  otp: string,
  { clientIp }: VisitorIp = {}
) {
  let authSession: AuthSession;
  try {
    const { data, error } = await getSupabaseAdmin({ clientIp }).auth.verifyOtp(
      {
        email,
        token: otp,
        type: "email",
      }
    );

    if (error) {
      throw error;
    }

    const { session } = data;

    if (!session) {
      throw new ShelfError({
        cause: null,
        message: "The session returned by Supabase is null",
        label,
      });
    }

    authSession = mapAuthSession(session);
  } catch (cause) {
    if (isAuthApiError(cause) && cause.code === "otp_expired") {
      throw createInvalidOtpError(cause, email);
    }

    let message =
      "Something went wrong. Please try again later or contact support.";
    let shouldBeCaptured = true;

    if (isAuthApiError(cause) && cause.message !== "") {
      message = cause.message;
      shouldBeCaptured = false;
    }

    throw new ShelfError({
      cause,
      message,
      label,
      shouldBeCaptured,
      additionalData: { email },
    });
  }

  const refusal = await refuseAuthenticatedLegacySession(authSession);
  if (refusal) {
    throw createInvalidOtpError(null, email);
  }

  return authSession;
}
