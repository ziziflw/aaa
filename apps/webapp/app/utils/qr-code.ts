import { SERVER_URL, URL_SHORTENER } from "~/utils/env";
import { isQrId } from "~/utils/id";
import { isBrowser } from "~/utils/is-browser";

/** Escapes a literal string for use inside a RegExp. */
function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Trims trailing slashes from a configured base URL. */
function normalizeBaseUrl(value: string | undefined | null): string {
  return (value ?? "").replace(/\/+$/, "");
}

/**
 * Bases a Shelf QR's `/qr/<id>` link may use.
 *
 * Generated labels encode `SERVER_URL`, but the scanner runs on the page's own
 * origin. The two can differ when the same instance is reached through an
 * alias: `127.0.0.1` versus `localhost`, a LAN IP, or a reverse proxy. Accept
 * the configured base and the current origin so our own label is never
 * mistaken for an external barcode.
 */
function getQrBases(): string[] {
  const bases = new Set<string>();
  const configuredServerUrl = isBrowser ? window.env?.SERVER_URL : SERVER_URL;

  if (configuredServerUrl) {
    bases.add(normalizeBaseUrl(configuredServerUrl));
  }

  if (isBrowser && typeof window !== "undefined" && window.location?.origin) {
    bases.add(normalizeBaseUrl(window.location.origin));
  }

  return Array.from(bases).filter(Boolean);
}

/**
 * Reads the QR id out of a Shelf QR code, or answers `null` when the value is
 * not one. This is the one rule for "is this a Shelf QR". Shelf QR codes can be:
 * 1. Raw QR ID (e.g., "cm4abc123...")
 * 2. <app origin>/qr/{qrId} format (e.g., "https://app.shelf.nu/qr/cm4abc123")
 * 3. URL_SHORTENER/{qrId} format (e.g., "https://eam.sh/cm4abc123")
 *
 * A url on our host or shortener answers its id even when the id is not one
 * `isQrId` accepts, so the caller can report a malformed Shelf QR instead of
 * treating it as somebody else's code.
 *
 * Runs in both the server and the browser. The hosts it matches must be
 * readable in both, so each one comes from a public source.
 */
export function getShelfQrId(value: string): string | null {
  if (isQrId(value)) {
    return value;
  }

  for (const appOrigin of getQrBases()) {
    const serverMatch = value.match(
      new RegExp(`^${escapeRegExp(appOrigin)}/qr/([a-zA-Z0-9]+)$`)
    );
    if (serverMatch) {
      return serverMatch[1];
    }
  }

  if (URL_SHORTENER) {
    const shortenerMatch = value.match(
      new RegExp(`^https://${escapeRegExp(URL_SHORTENER)}/([a-zA-Z0-9]+)$`)
    );
    if (shortenerMatch) {
      return shortenerMatch[1];
    }
  }

  return null;
}
