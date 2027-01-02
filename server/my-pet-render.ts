/**
 * Dispatch one My Pet image edit to the resolved provider/model.
 * Missing keys fail here. There is no fallback to another provider.
 */
import {
  assertMyPetRouteAllowed,
  capMyPetQualityForShop,
  resolveMyPetRenderRoute,
  type MyPetResolvedRenderRoute,
  type MyPetStyleRenderRoutes,
  type MyPetRenderRoute,
} from "@shared/myPetRenderRoute";
import type { MyPetRenderParams } from "@shared/myPetSettings";
import { measureTransparency, isOpaqueNativeOutput } from "./native-transparency";
import {
  CREDENTIALS,
  ProviderCredentialUnavailableError,
  RENDERERS,
  readCredential,
  readPlatformReplicateToken,
} from "./generation-providers";
import { renderOpenAIImage } from "./openai-image-client";
import { renderReplicateImageEdit, renderReplicateModelEdit, type ReplicateImageEditResult } from "./replit_integrations/image/client";

export class MyPetRenderRouteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MyPetRenderRouteError";
  }
}

function myPetOpenAICredential() {
  return CREDENTIALS["openai:petposterous"];
}

export function resolveAndCapMyPetRender(input: {
  shopDomain: string;
  listingProvider?: string | null;
  listingModel?: string | null;
  artStyle?: string | null;
  productFamily?: string | null;
  shopRoute?: MyPetRenderRoute | null;
  styleRoutes?: MyPetStyleRenderRoutes | null;
  renderParams: MyPetRenderParams;
}): { route: MyPetResolvedRenderRoute; renderParams: MyPetRenderParams } {
  const route = resolveMyPetRenderRoute(input);
  try {
    assertMyPetRouteAllowed(route, input.productFamily);
  } catch (err) {
    console.error(
      `[my-pet] render route blocked shop=${input.shopDomain} provider=${route.provider} model=${route.modelSlug} ` +
        `choice=${route.choiceLevel} family=${input.productFamily || "apparel"}: ${(err as Error).message}`,
    );
    throw err;
  }
  const quality = capMyPetQualityForShop(input.shopDomain, input.renderParams.quality);
  return {
    route,
    renderParams: quality === input.renderParams.quality ? input.renderParams : { ...input.renderParams, quality },
  };
}

export function logMyPetRenderChoice(args: {
  shop: string;
  candidateId?: string | null;
  route: MyPetResolvedRenderRoute;
  quality: string;
}): void {
  console.log(
    `[my-pet] render route shop=${args.shop} candidate=${args.candidateId?.slice(0, 8) || "?"} ` +
      `provider=${args.route.provider} model=${args.route.modelSlug} quality=${args.quality} choice=${args.route.choiceLevel}`,
  );
}

function nb2AspectRatio(size: string): string {
  if (size === "1024x1536") return "2:3";
  if (size === "1536x1024") return "3:2";
  if (size === "1024x1024") return "1:1";
  return "match_input_image";
}

export async function runMyPetImageEdit(args: {
  prompt: string;
  designUrl: string;
  petUrl: string;
  renderParams: MyPetRenderParams;
  route: MyPetResolvedRenderRoute;
}): Promise<ReplicateImageEditResult> {
  const refs = [args.designUrl, args.petUrl];
  if (args.route.provider === "replicate" && args.route.model === "sunburst") {
    let token: string;
    try {
      token = readPlatformReplicateToken();
    } catch (err) {
      console.error(`[my-pet] Replicate Sunburst key missing: ${(err as Error).message}`);
      throw err;
    }
    return renderReplicateImageEdit({
      token,
      modelSlug: args.route.modelSlug,
      prompt: args.prompt,
      references: refs,
      size: args.renderParams.size,
      quality: args.renderParams.quality,
      background: args.renderParams.background,
      outputFormat: args.renderParams.outputFormat,
      outputCompression: args.renderParams.outputCompression,
      moderation: args.renderParams.moderation,
    });
  }

  if (args.route.provider === "replicate" && args.route.model === "nano-banana-2") {
    let token: string;
    try {
      token = readPlatformReplicateToken();
    } catch (err) {
      console.error(`[my-pet] Replicate Nano Banana 2 key missing: ${(err as Error).message}`);
      throw err;
    }
    return renderReplicateModelEdit({
      token,
      modelSlug: args.route.modelSlug,
      checkTransparency: false,
      input: {
        prompt: args.prompt,
        image_input: refs,
        output_format: "png",
        aspect_ratio: nb2AspectRatio(args.renderParams.size),
        resolution: "1K",
      },
    });
  }

  if (args.route.provider === "openai" && args.route.model === "sunburst") {
    const credential = myPetOpenAICredential();
    let apiKey: string;
    try {
      apiKey = await readCredential(credential);
    } catch (err) {
      const reason = err instanceof ProviderCredentialUnavailableError
        ? `${credential.credentialKey} is not set`
        : (err as Error).message;
      console.error(`[my-pet] OpenAI Sunburst key missing: ${reason}`);
      throw err;
    }
    const started = Date.now();
    const result = await renderOpenAIImage({
      apiKey,
      credential,
      renderer: RENDERERS["openai-sunburst"],
      prompt: args.prompt,
      background: args.renderParams.background,
      references: refs,
      quality: args.renderParams.quality,
      size: args.renderParams.size === "auto" ? undefined : args.renderParams.size,
      aspectRatio: args.renderParams.size === "1536x1024" ? "3:2" : args.renderParams.size === "1024x1024" ? "1:1" : "2:3",
    });
    let transparent: boolean | null = null;
    let transparentFraction: number | null = null;
    if (args.renderParams.background === "transparent") {
      try {
        const report = await measureTransparency(result.data);
        transparentFraction = report.transparentFraction;
        transparent = !isOpaqueNativeOutput(report);
        console.log(
          `[OpenAI] ${args.route.modelSlug} alpha check: transparent=${report.transparentFraction.toFixed(3)} ` +
            `opaqueBorder=${report.opaqueBorderFraction.toFixed(3)} ok=${transparent}`,
        );
      } catch (err) {
        console.warn(`[OpenAI] ${args.route.modelSlug} transparency check failed:`, (err as Error)?.message ?? err);
      }
    }
    return {
      mimeType: result.mimeType,
      data: result.data,
      durationMs: result.durationMs || Date.now() - started,
      providerRequestId: result.requestId,
      providerRequestUrl: null,
      transparent,
      transparentFraction,
    };
  }

  const message = `My Pet render route ${args.route.provider}/${args.route.model} is not available`;
  console.error(`[my-pet] ${message}`);
  throw new MyPetRenderRouteError(message);
}

export function myPetRouteCredential(route: MyPetResolvedRenderRoute): { provider: string; scope: string; ref: string } {
  if (route.provider === "openai") {
    const cred = myPetOpenAICredential();
    return { provider: "openai", scope: cred.scope, ref: cred.id };
  }
  const cred = CREDENTIALS["replicate:shared"];
  return { provider: "replicate", scope: cred.scope, ref: cred.id };
}
