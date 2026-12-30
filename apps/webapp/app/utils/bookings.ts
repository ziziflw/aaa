import type { Booking, Currency } from "@prisma/client";
import { BookingStatus } from "@prisma/client";
import type { RolePolicy } from "@shelf/permissions";
import { BADGE_COLORS, type BadgeColorScheme } from "./badge-colors";
import { formatCurrency } from "./currency";
import { canRemoveBookingItems } from "./permissions/role-access";
import type { BookingStatusName, RoleAccess } from "./permissions/role-access";
import type { UserNameFields } from "./user";
import { resolveTeamMemberName } from "./user";

export type BookingApprovalSwitches = {
  requireApprovalForBase: boolean;
  requireApprovalForSelfService: boolean;
};

export const BOOKING_APPROVAL_SWITCHES_SELECT = {
  requireApprovalForBase: true,
  requireApprovalForSelfService: true,
} as const;

export const BOOKING_APPROVAL_ENABLED_WHERE: {
  OR: Partial<BookingApprovalSwitches>[];
} = {
  OR: [
    { requireApprovalForBase: true },
    { requireApprovalForSelfService: true },
  ],
};

export const PENDING_APPROVAL_NOTE_STATUS = "PENDING_APPROVAL";

export function isBookingApprovalEnabled(
  settings: Partial<BookingApprovalSwitches> | null | undefined
): boolean {
  return Boolean(
    settings?.requireApprovalForBase || settings?.requireApprovalForSelfService
  );
}

export function roleReservesAsRequest({
  approvalSetting,
  settings,
}: {
  approvalSetting: RolePolicy["bookings"]["approvalSetting"] | null | undefined;
  settings: Partial<BookingApprovalSwitches> | null | undefined;
}): boolean {
  if (approvalSetting === "base") {
    return Boolean(settings?.requireApprovalForBase);
  }
  if (approvalSetting === "selfService") {
    return Boolean(settings?.requireApprovalForSelfService);
  }
  return false;
}

export function isBookingPendingApproval({
  status,
  approvedAt,
  requireBookingApproval,
}: {
  status: BookingStatus;
  approvedAt: Date | string | null | undefined;
  requireBookingApproval: boolean;
}): boolean {
  return (
    requireBookingApproval &&
    status === BookingStatus.RESERVED &&
    approvedAt === null
  );
}

const REMOVABLE_STATUSES: BookingStatus[] = [
  BookingStatus.DRAFT,
  BookingStatus.RESERVED,
  BookingStatus.ONGOING,
  BookingStatus.OVERDUE,
];

export function canUserRemoveBookingAssets(booking: Pick<Booking, "status">) {
  return REMOVABLE_STATUSES.includes(booking.status);
}

export function mayRemoveBookingItems({
  canUpdateBooking,
  access,
  bookingStatus,
}: {
  canUpdateBooking: boolean;
  access: RoleAccess;
  bookingStatus: BookingStatusName;
}): boolean {
  return canUpdateBooking && canRemoveBookingItems({ access, bookingStatus });
}

export function bookingCustodianIsSelf(
  access: Pick<RoleAccess, "policy">
): boolean {
  return access.policy.bookings.custodianPicker === "self";
}

export function canWriteBooking({
  booking,
  userId,
  access,
}: {
  booking: { creatorId: string | null; custodianUserId: string | null };
  userId: string;
  access: Pick<RoleAccess, "bookings">;
}): boolean {
  return (
    access.bookings.writeAll ||
    booking.creatorId === userId ||
    booking.custodianUserId === userId
  );
}

export const bookingStatusColorMap: {
  [key in BookingStatus]: BadgeColorScheme;
} = {
  DRAFT: BADGE_COLORS.gray,
  RESERVED: BADGE_COLORS.blue,
  ONGOING: BADGE_COLORS.violet,
  OVERDUE: BADGE_COLORS.red,
  COMPLETE: BADGE_COLORS.green,
  ARCHIVED: BADGE_COLORS.gray,
  CANCELLED: BADGE_COLORS.gray,
};

export function getBookingCustodianName(booking: {
  custodianTeamMember?: { name: string } | null;
  custodianUser?: UserNameFields | null;
}): string | null {
  if (booking.custodianTeamMember) {
    return resolveTeamMemberName({
      name: booking.custodianTeamMember.name,
    });
  }
  if (booking.custodianUser) {
    return resolveTeamMemberName({
      name: "",
      user: booking.custodianUser,
    });
  }
  return null;
}

export function calculateTotalValueOfAssets({
  assets,
  currency,
  locale,
}: {
  assets: {
    valuation: number | null;
    bookedQuantity: number | null;
  }[];
  currency: Currency;
  locale: string;
}): string {
  const value = assets.reduce(
    (acc, { valuation, bookedQuantity }) =>
      acc + (valuation ?? 0) * (bookedQuantity ?? 1),
    0
  );
  return formatCurrency({
    value: value,
    locale,
    currency,
  });
}
