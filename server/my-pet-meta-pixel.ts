/**
 * Per-shop Meta Pixel CAPI settings. The access token is encrypted at rest
 * and never returned to the admin UI or any storefront payload.
 */
import {
  appEncryptionConfigured,
  decryptAppSecret,
  encryptAppSecret,
  lastFour,
} from "./credential-crypto";
import { normalizeFacebookPixelId } from "./my-pet-meta-capi";

export type ShopMetaPixelPublic = {
  enabled: boolean;
  pixelId: string;
  tokenConfigured: boolean;
  tokenLastFour: string;
  configuredAt: string | null;
  encryptionConfigured: boolean;
};

export type ShopMetaPixelCapiConfig = {
  enabled: boolean;
  pixelId: string;
  accessToken: string;
  configured: boolean;
};

function emptyPublic(): ShopMetaPixelPublic {
  return {
    enabled: false,
    pixelId: "",
    tokenConfigured: false,
    tokenLastFour: "",
    configuredAt: null,
    encryptionConfigured: appEncryptionConfigured(),
  };
}

export function decideShopCapiSkip(config: {
  enabled: boolean;
  pixelId: string;
  accessToken: string;
  configured: boolean;
}): "shop_capi_disabled" | "shop_capi_missing_config" | null {
  if (!config.configured && !config.enabled && !config.pixelId && !config.accessToken) {
    return "shop_capi_missing_config";
  }
  if (!config.enabled) return "shop_capi_disabled";
  if (!normalizeFacebookPixelId(config.pixelId) || !config.accessToken) return "shop_capi_missing_config";
  return null;
}

async function settingsRow(shop: string) {
  const { eq } = await import("drizzle-orm");
  const { db } = await import("./db");
  const { myPetSettings } = await import("@shared/schema");
  const { getMyPetSettings } = await import("./my-pet");
  await getMyPetSettings(shop);
  const [row] = await db
    .select({
      enabled: myPetSettings.metaPixelEnabled,
      pixelId: myPetSettings.metaPixelId,
      token: myPetSettings.metaPixelCapiAccessToken,
      configuredAt: myPetSettings.metaPixelConfiguredAt,
    })
    .from(myPetSettings)
    .where(eq(myPetSettings.shopDomain, shop))
    .limit(1);
  return row || null;
}

export async function getShopMetaPixelPublic(shop: string): Promise<ShopMetaPixelPublic> {
  const row = await settingsRow(shop);
  if (!row) return emptyPublic();
  let tokenLastFour = "";
  const tokenConfigured = !!row.token;
  if (tokenConfigured && appEncryptionConfigured()) {
    try {
      tokenLastFour = lastFour(decryptAppSecret(String(row.token)));
    } catch {
      tokenLastFour = "";
    }
  }
  return {
    enabled: !!row.enabled,
    pixelId: String(row.pixelId || ""),
    tokenConfigured,
    tokenLastFour,
    configuredAt: row.configuredAt ? new Date(row.configuredAt).toISOString() : null,
    encryptionConfigured: appEncryptionConfigured(),
  };
}

export async function loadShopMetaPixelCapi(shop: string): Promise<ShopMetaPixelCapiConfig> {
  const { eq } = await import("drizzle-orm");
  const { db } = await import("./db");
  const { myPetSettings } = await import("@shared/schema");
  const [row] = await db
    .select({
      enabled: myPetSettings.metaPixelEnabled,
      pixelId: myPetSettings.metaPixelId,
      token: myPetSettings.metaPixelCapiAccessToken,
      configuredAt: myPetSettings.metaPixelConfiguredAt,
    })
    .from(myPetSettings)
    .where(eq(myPetSettings.shopDomain, shop))
    .limit(1);
  if (!row) {
    return { enabled: false, pixelId: "", accessToken: "", configured: false };
  }
  let accessToken = "";
  if (row.token) {
    if (!appEncryptionConfigured()) {
      console.error("[my-pet] Meta Pixel CAPI token read blocked: APP_ENCRYPTION_KEY is not set");
    } else {
      try {
        accessToken = decryptAppSecret(String(row.token)).trim();
      } catch (err) {
        console.error("[my-pet] Meta Pixel CAPI token decrypt failed:", (err as Error)?.message || err);
      }
    }
  }
  return {
    enabled: !!row.enabled,
    pixelId: normalizeFacebookPixelId(row.pixelId),
    accessToken,
    configured: !!(row.configuredAt || row.pixelId || row.token),
  };
}

export async function saveShopMetaPixelSettings(shop: string, patch: {
  enabled?: unknown;
  pixelId?: unknown;
  accessToken?: unknown;
}): Promise<ShopMetaPixelPublic> {
  const current = await getShopMetaPixelPublic(shop);
  const enabled = patch.enabled === undefined ? current.enabled : !!patch.enabled;
  const pixelId = patch.pixelId === undefined ? current.pixelId : String(patch.pixelId || "").trim();
  const incomingToken = typeof patch.accessToken === "string" ? patch.accessToken.trim() : "";

  if (pixelId && !normalizeFacebookPixelId(pixelId)) {
    throw new Error("Meta Pixel ID must be the numeric ID from Events Manager");
  }
  if (enabled && !normalizeFacebookPixelId(pixelId)) {
    throw new Error("Meta Pixel ID is required when server-side events are enabled");
  }
  if (incomingToken && !appEncryptionConfigured()) {
    throw new Error("APP_ENCRYPTION_KEY is not set, so the access token cannot be saved");
  }
  if (enabled && !incomingToken && !current.tokenConfigured) {
    throw new Error("CAPI Access Token is required when server-side events are enabled");
  }

  const { eq } = await import("drizzle-orm");
  const { db } = await import("./db");
  const { myPetSettings } = await import("@shared/schema");
  const update: {
    metaPixelEnabled: boolean;
    metaPixelId: string | null;
    metaPixelCapiAccessToken?: string;
    metaPixelConfiguredAt: Date;
    updatedAt: Date;
  } = {
    metaPixelEnabled: enabled,
    metaPixelId: pixelId || null,
    metaPixelConfiguredAt: new Date(),
    updatedAt: new Date(),
  };
  if (incomingToken) update.metaPixelCapiAccessToken = encryptAppSecret(incomingToken);

  await db.update(myPetSettings).set(update).where(eq(myPetSettings.shopDomain, shop));
  return getShopMetaPixelPublic(shop);
}
