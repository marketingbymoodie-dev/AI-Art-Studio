/**
 * Who the My Pet save / Press email is from.
 *
 * Petposterous and Pet Stage have a verified sender. Every other shop uses
 * only what that shop has saved, then RESEND_FROM, then the Resend test
 * sender. A shop with nothing saved is never sent as Petposterous.
 */

export const MY_PET_EMAIL_SEND_FAILED_MESSAGE =
  "We couldn't send your email right now, please try again";

export const MY_PET_PRESS_EMAIL_FROM_NAME = "Petposterous";
export const MY_PET_PRESS_EMAIL_FROM_ADDRESS = "hello@notify.petposterous.com";
export const MY_PET_PRESS_EMAIL_REPLY_TO = "hello@petposterous.com";
export const MY_PET_EMAIL_TEST_FROM = "My Pet <onboarding@resend.dev>";

const PRESS_EMAIL_SHOPS = new Set([
  "h7epay-gh.myshopify.com",
  "petstage.myshopify.com",
]);

export type MyPetEmailSenderFields = {
  fromName: string | null;
  fromAddress: string | null;
  replyTo: string | null;
};

export type MyPetEmailSender = {
  from: string;
  replyTo?: string;
};

export class MyPetEmailSendError extends Error {
  constructor(detail: string) {
    super(detail);
    this.name = "MyPetEmailSendError";
  }
}

function shopDomain(shop: string | null | undefined): string {
  let s = String(shop || "").trim().toLowerCase();
  s = s.replace(/^https?:\/\//, "");
  const slash = s.indexOf("/");
  if (slash >= 0) s = s.slice(0, slash);
  if (!s) return "";
  if (s.endsWith(".myshopify.com")) return s;
  if (/^[a-z0-9][a-z0-9-]*$/.test(s)) return `${s}.myshopify.com`;
  return s;
}

function cleanName(value: unknown): string | null {
  const name = String(value ?? "").replace(/[\r\n<>]/g, "").trim().slice(0, 80);
  return name || null;
}

function cleanEmail(value: unknown): string | null {
  const email = String(value ?? "").trim().toLowerCase();
  if (!email) return null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("Enter a valid email address");
  }
  return email;
}

export function isPetposterousPressEmailShop(shop: string | null | undefined): boolean {
  return PRESS_EMAIL_SHOPS.has(shopDomain(shop));
}

export function defaultMyPetEmailSender(shop: string | null | undefined): MyPetEmailSenderFields {
  if (!isPetposterousPressEmailShop(shop)) {
    return { fromName: null, fromAddress: null, replyTo: null };
  }
  return {
    fromName: MY_PET_PRESS_EMAIL_FROM_NAME,
    fromAddress: MY_PET_PRESS_EMAIL_FROM_ADDRESS,
    replyTo: MY_PET_PRESS_EMAIL_REPLY_TO,
  };
}

export function readMyPetEmailSenderPatch(
  patch: { emailFromName?: unknown; emailFromAddress?: unknown; emailReplyTo?: unknown },
  current: MyPetEmailSenderFields,
): MyPetEmailSenderFields {
  return {
    fromName: Object.prototype.hasOwnProperty.call(patch, "emailFromName") ? cleanName(patch.emailFromName) : current.fromName,
    fromAddress: Object.prototype.hasOwnProperty.call(patch, "emailFromAddress") ? cleanEmail(patch.emailFromAddress) : current.fromAddress,
    replyTo: Object.prototype.hasOwnProperty.call(patch, "emailReplyTo") ? cleanEmail(patch.emailReplyTo) : current.replyTo,
  };
}

function formatFrom(fields: MyPetEmailSenderFields): MyPetEmailSender | null {
  if (!fields.fromAddress) return null;
  const from = fields.fromName ? `${fields.fromName} <${fields.fromAddress}>` : fields.fromAddress;
  return fields.replyTo ? { from, replyTo: fields.replyTo } : { from };
}

/**
 * Stored shop fields win. Petposterous and Pet Stage otherwise use the
 * verified notify domain. Any other shop uses RESEND_FROM, then the
 * Resend test sender.
 */
export function resolveMyPetEmailSender(args: {
  shopDomain: string;
  settings?: Partial<MyPetEmailSenderFields> | null;
  resendFrom?: string | null;
}): MyPetEmailSender {
  const stored = formatFrom({
    fromName: args.settings?.fromName ?? null,
    fromAddress: args.settings?.fromAddress ?? null,
    replyTo: args.settings?.replyTo ?? null,
  });
  if (stored) return stored;
  const shopDefault = formatFrom(defaultMyPetEmailSender(args.shopDomain));
  if (shopDefault) return shopDefault;
  const envFrom = String(args.resendFrom || "").replace(/[\r\n]/g, "").trim();
  if (envFrom) return { from: envFrom };
  return { from: MY_PET_EMAIL_TEST_FROM };
}
