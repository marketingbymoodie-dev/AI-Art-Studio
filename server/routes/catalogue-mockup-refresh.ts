import type { Express, RequestHandler, Response } from "express";
import { mockupRefreshAllowed, mockupRefreshShopAllowed, parseMockupRefreshRequest } from "@shared/catalogueMockupRefresh";
import { catalogueShopAllowed, catalogueShopDomain, operatorCatalogueForShop } from "@shared/operatorCatalogue";
import { requirePlatformAdmin } from "../platformAdmin";

export function registerCatalogueMockupRefreshRoutes(app: Express, deps: { isAuthenticated: RequestHandler }) {
  const { isAuthenticated } = deps;

  app.post("/api/platform/catalogue-studio/mockup-refresh", isAuthenticated, async (req: any, res: Response) => {
    if (!requirePlatformAdmin(req, res)) return;
    if (!mockupRefreshAllowed()) {
      res.status(403).json({ error: "Mockup refresh runs on staging only." });
      return;
    }
    const session = catalogueShopDomain(req.shopDomain);
    if (!catalogueShopAllowed(session)) {
      res.status(403).json({ error: "Catalogue changes are not available for this store." });
      return;
    }
    const shop = operatorCatalogueForShop(session).shop;
    if (!mockupRefreshShopAllowed(shop)) {
      res.status(403).json({ error: "Mockup refresh is available on the staging demo stores only." });
      return;
    }
    const parsed = parseMockupRefreshRequest(req.body);
    if ("error" in parsed) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    try {
      const { refreshCatalogueMockups } = await import("../catalogue-mockup-refresh");
      res.json(await refreshCatalogueMockups(shop, parsed));
    } catch (e: any) {
      res.status(400).json({ error: String(e?.message || e) });
    }
  });
}
