/**
 * Server-only Klaviyo Events API. The private key lives in the environment
 * (KLAVIYO_PRIVATE_API_KEY) and is never read from the client bundle.
 */
export const KLAVIYO_PRIVATE_API_KEY_ENV = "KLAVIYO_PRIVATE_API_KEY";

const KLAVIYO_REVISION = "2024-10-15";

export type KlaviyoTrackResult = "sent" | "skipped" | "failed";

export async function trackKlaviyoEvent(args: {
  metric: string;
  email: string;
  uniqueId: string;
  properties: Record<string, string | number | boolean>;
}): Promise<KlaviyoTrackResult> {
  const key = String(process.env[KLAVIYO_PRIVATE_API_KEY_ENV] || "").trim();
  if (!key) {
    console.warn(`[klaviyo] ${KLAVIYO_PRIVATE_API_KEY_ENV} is not set — skipped ${args.metric}`);
    return "skipped";
  }
  const properties: Record<string, string | number | boolean> = {};
  for (const [name, value] of Object.entries(args.properties)) {
    if (name.toLowerCase() === "code" || name.toLowerCase() === "press_code") continue;
    properties[name] = value;
  }
  const body = {
    data: {
      type: "event",
      attributes: {
        properties,
        time: new Date().toISOString(),
        unique_id: args.uniqueId,
        metric: { data: { type: "metric", attributes: { name: args.metric } } },
        profile: { data: { type: "profile", attributes: { email: args.email } } },
      },
    },
  };
  try {
    const res = await fetch("https://a.klaviyo.com/api/events/", {
      method: "POST",
      headers: {
        Authorization: `Klaviyo-API-Key ${key}`,
        accept: "application/vnd.api+json",
        "content-type": "application/vnd.api+json",
        revision: KLAVIYO_REVISION,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      console.warn(`[klaviyo] ${args.metric} failed status=${res.status} body=${text.slice(0, 180)}`);
      return "failed";
    }
    return "sent";
  } catch (err) {
    console.warn(`[klaviyo] ${args.metric} failed:`, (err as Error)?.message || err);
    return "failed";
  }
}
