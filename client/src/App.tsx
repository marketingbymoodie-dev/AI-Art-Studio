import { Switch, Route, Router as WouterRouter } from "wouter";
import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "./lib/queryClient";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ShopifyProvider } from "./lib/shopify";
import { ROUTER_BASE } from "./lib/urlBase";

import Home from "@/pages/home";
import DesignPage from "@/pages/design";
import DesignsPage from "@/pages/designs";
import OrdersPage from "@/pages/orders";
import EmbedDesign from "@/pages/embed-design";
import StorefrontGoogleAuthPage from "@/pages/storefront-google-auth";
import TestSizeChart from "@/pages/test-size-chart";
import ZipHoodieAopCalibrationPage from "@/pages/mockup-calibration/zip-hoodie-aop";
import AopCalibrationMapperPage from "@/pages/aop-calibration-mapper";
import HoodieTemplateMapperPage from "@/pages/hoodie-template-mapper";
import FlatCalibrationMapperPage from "@/pages/flat-calibration-mapper";
import PlatformCatalogPage from "@/pages/platform-catalog";
import OperatorCatalogPage from "@/pages/operator-catalog";
import PlatformGenerationHealthPage from "@/pages/platform-generation-health";
import PlatformProductIntelligencePage from "@/pages/platform-product-intelligence";
import PlatformShippingPage from "@/pages/platform-shipping";
import CatalogueStudioPage from "@/pages/admin/catalogue-studio";
import ColourBlanksPage from "@/pages/admin/colour-blanks";
import MockupRefreshPage from "@/pages/admin/mockup-refresh";
import ConceptBoardPage from "@/pages/admin/concept-board";
import CatalogueBulkImportPage from "@/pages/admin/CatalogueBulkImport";
import PlatformPricingModellerPage from "@/pages/admin/platform-pricing-modeller";
import PlatformApiKeysPage from "@/pages/admin/platform-api-keys";
import NotFound from "@/pages/not-found";

import AdminSetupPage from "@/pages/admin/setup";
import AdminDashboard from "@/pages/admin/dashboard";
import AdminSettings from "@/pages/admin/settings";
import AdminProducts from "@/pages/admin/products";
import AdminStyles from "@/pages/admin/styles";
import AdminCoupons from "@/pages/admin/coupons";
import AdminCredits from "@/pages/admin/credits";
import AdminCreateProduct from "@/pages/admin/create-product";
import AdminCustomizerPages from "@/pages/admin/customizer-pages";
import AdminDesignStudio from "@/pages/admin/design-studio";
import AdminPlanPicker from "@/pages/admin/plan-picker-page";
import AdminInsights from "@/pages/admin/insights";
import PlatformCreatorsPage from "@/pages/admin/platform-creators";
import PlatformLandingPage from "@/pages/admin/platform-landing";
import PlatformTermsPage from "@/pages/admin/platform-terms";
import LuxeLandingPage from "@/pages/creators/luxe-landing";
import CreatorApplyPage from "@/pages/creators/apply";
import CreatorPathStorefrontPage, {
  CreatorBootStorefrontPage,
  hasCreatorBootPayload,
} from "@/pages/creators/storefront";
import CreatorPortalLoginPage from "@/pages/portal/login";
import CreatorPortalDashboardPage from "@/pages/portal/dashboard";
import AdminSupportPage from "@/pages/admin/support";
import AdminHowToPage from "@/pages/admin/how-to";
import PlatformSupportPage from "@/pages/admin/platform-support";
import PlatformHowToPage from "@/pages/admin/platform-how-to";
import PlatformNewsletterPage from "@/pages/admin/platform-newsletter";
import MyPetSettingsPage from "@/pages/admin/my-pet-settings";
import MetaPixelSettingsPage from "@/pages/admin/meta-pixel";
import MyPetRunsPage from "@/pages/admin/my-pet-runs";
import MyPetSourceDesignsPage from "@/pages/admin/my-pet-source-designs";

// DEV-ONLY: Storefront preview launcher — tree-shaken out of production builds
import DevStorefrontPreview from "@/pages/dev-storefront-preview";
// DEV-ONLY: Hoodie AOP Placer playground (Stage 2 — pre-embed integration)
import DevHoodiePlacerPage from "@/pages/dev-hoodie-placer";

function AppRouter() {
  // Path-based /c/:username/* must use the main router. Boot HTML is also
  // injected on those URLs, and the subdomain switch would treat /c/x/cart as home.
  const pathBasedCreator =
    typeof window !== "undefined" && window.location.pathname.startsWith("/c/");
  // Creator subdomain boot: server injected window.__CREATOR__ — isolate storefront SPA.
  if (hasCreatorBootPayload() && !pathBasedCreator) {
    return (
      <Switch>
        <Route path="/s/designer" component={EmbedDesign} />
        <Route path="/products" component={CreatorBootStorefrontPage} />
        <Route path="/about" component={CreatorBootStorefrontPage} />
        <Route path="/cart" component={CreatorBootStorefrontPage} />
        <Route path="/customize/:handle" component={CreatorBootStorefrontPage} />
        <Route path="/" component={CreatorBootStorefrontPage} />
        <Route component={CreatorBootStorefrontPage} />
      </Switch>
    );
  }

  return (
    <Switch>
      {/* Home */}
      <Route path="/" component={Home} />

      {/* Main app */}
      <Route path="/design" component={DesignPage} />
      <Route path="/designs" component={DesignsPage} />
      <Route path="/my-designs" component={DesignsPage} />
      <Route path="/orders" component={OrdersPage} />
      <Route path="/embed/design" component={EmbedDesign} />
      <Route path="/test-size-chart" component={TestSizeChart} />
      <Route path="/mockup-calibration/zip-hoodie-aop" component={ZipHoodieAopCalibrationPage} />
      <Route path="/admin/aop-calibration-mapper" component={AopCalibrationMapperPage} />
      <Route path="/admin/hoodie-template-mapper" component={HoodieTemplateMapperPage} />
      <Route path="/admin/platform/catalog" component={PlatformCatalogPage} />
      <Route path="/admin/platform/operator-catalog" component={OperatorCatalogPage} />
      <Route path="/admin/platform/generation-health" component={PlatformGenerationHealthPage} />
      <Route path="/admin/platform/product-intelligence" component={PlatformProductIntelligencePage} />
      <Route path="/admin/platform/shipping" component={PlatformShippingPage} />
      <Route path="/admin/catalogue-studio/colour-blanks" component={ColourBlanksPage} />
      <Route path="/admin/catalogue-studio/mockup-refresh" component={MockupRefreshPage} />
      <Route path="/admin/catalogue-studio" component={CatalogueStudioPage} />
      <Route path="/admin/concept-board" component={ConceptBoardPage} />
      <Route path="/admin/catalogue-import" component={CatalogueBulkImportPage} />
      <Route path="/admin/platform/pricing-modeller" component={PlatformPricingModellerPage} />
      <Route path="/admin/platform/api-keys" component={PlatformApiKeysPage} />
      <Route path="/admin/platform/creators" component={PlatformCreatorsPage} />
      <Route path="/admin/platform/landing" component={PlatformLandingPage} />
      <Route path="/admin/platform/terms" component={PlatformTermsPage} />
      <Route path="/admin/platform/support" component={PlatformSupportPage} />
      <Route path="/admin/platform/how-to" component={PlatformHowToPage} />
      <Route path="/admin/platform/newsletter" component={PlatformNewsletterPage} />
      <Route path="/admin/platform/flat-calibrator/:blueprintId" component={FlatCalibrationMapperPage} />
      <Route path="/admin/my-pet-settings" component={MyPetSettingsPage} />
      <Route path="/admin/meta-pixel" component={MetaPixelSettingsPage} />
      <Route path="/admin/my-pet-runs" component={MyPetRunsPage} />
      <Route path="/admin/my-pet-source-designs" component={MyPetSourceDesignsPage} />

      {/* Creator Marketplace marketing (public) */}
      <Route path="/beta" component={LuxeLandingPage} />
      <Route path="/creators/apply" component={CreatorApplyPage} />
      <Route path="/creators" component={LuxeLandingPage} />
      <Route path="/shopify-beta" component={LuxeLandingPage} />
      <Route path="/c/:username/products" component={CreatorPathStorefrontPage} />
      <Route path="/c/:username/about" component={CreatorPathStorefrontPage} />
      <Route path="/c/:username/cart" component={CreatorPathStorefrontPage} />
      <Route path="/c/:username/customize/:handle" component={CreatorPathStorefrontPage} />
      <Route path="/c/:username" component={CreatorPathStorefrontPage} />

      {/* Creator Portal (OTP auth — own data only) */}
      <Route path="/portal/login" component={CreatorPortalLoginPage} />
      <Route path="/portal" component={CreatorPortalDashboardPage} />

      {/* Storefront designer — dedicated path, never initializes App Bridge */}
      <Route path="/s/designer" component={EmbedDesign} />
      <Route path="/storefront/google-auth" component={StorefrontGoogleAuthPage} />

      {/* Admin */}
      <Route path="/admin/setup" component={AdminSetupPage} />
      <Route path="/admin/settings" component={AdminSettings} />
      <Route path="/admin/support" component={AdminSupportPage} />
      <Route path="/admin/how-to" component={AdminHowToPage} />
      <Route path="/admin/products" component={AdminProducts} />
      <Route path="/admin/styles" component={AdminStyles} />
      <Route path="/admin/coupons" component={AdminCoupons} />
      <Route path="/admin/credits" component={AdminCredits} />
      <Route path="/admin/create-product" component={AdminCreateProduct} />
      <Route path="/admin/customizer-pages" component={AdminCustomizerPages} />
      <Route path="/admin/design-studio" component={AdminDesignStudio} />
      <Route path="/admin/plan" component={AdminPlanPicker} />
      <Route path="/admin/insights" component={AdminInsights} />
      <Route path="/admin" component={AdminDashboard} />

      {/* DEV-ONLY: Storefront preview launcher */}
      {import.meta.env.DEV && (
        <Route path="/dev/storefront" component={DevStorefrontPreview} />
      )}
      {/* DEV-ONLY: Hoodie AOP Placer playground */}
      {import.meta.env.DEV && (
        <Route path="/dev/hoodie-placer" component={DevHoodiePlacerPage} />
      )}

      {/* Fallback */}
      <Route component={NotFound} />
    </Switch>
  );
}

export default function App() {
  return (
    <WouterRouter base={ROUTER_BASE}>
      <ShopifyProvider>
        <QueryClientProvider client={queryClient}>
          <TooltipProvider>
            <AppRouter />
            <Toaster />
          </TooltipProvider>
        </QueryClientProvider>
      </ShopifyProvider>
    </WouterRouter>
  );
}
// trigger build Wed Mar 25 03:23:03 EDT 2026
// rebuild 1774423579
