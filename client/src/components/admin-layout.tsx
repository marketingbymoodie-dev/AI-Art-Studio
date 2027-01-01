import { useEffect, useState } from "react";
import { Link, useLocation } from "wouter";
import { useAuth } from "@/hooks/use-auth";
import { useQuery } from "@tanstack/react-query";
import { isShopifyEmbedded, getShopifyParams } from "@/lib/shopify";
import { openedOutsideShopify } from "@/lib/shopifyContext";
import { stagingCatalogueStudioUrl } from "@shared/themeEditorUrl";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
  SidebarHeader,
  SidebarFooter,
  SidebarInset,
} from "@/components/ui/sidebar";
import { 
  Settings, 
  Package, 
  Ticket, 
  Palette, 
  BarChart3, 
  CreditCard, 
  Plus, 
  LogOut,
  Store,
  Image,
  ShoppingCart,
  LayoutTemplate,
  TrendingUp,
  Globe,
  Crosshair,
  Shirt,
  Sparkles,
  Activity,
  Calculator,
  Users,
  Megaphone,
  LifeBuoy,
  BookOpen,
  Scale,
  Mail,
  Truck,
  KeyRound,
  Upload,
  Camera,
  Lightbulb,
} from "lucide-react";
import type { Merchant, CustomizerPage } from "@shared/schema";
import PrintifyNagModal from "@/components/admin/PrintifyNagModal";

interface AdminLayoutProps {
  children: React.ReactNode;
}

const menuItems = [
  { title: "Dashboard", url: "/admin", icon: BarChart3 },
  { title: "Setup", url: "/admin/setup", icon: Sparkles },
  { title: "Products", url: "/admin/products", icon: Package },
  { title: "Preview Studio", url: "/admin/create-product", icon: Plus },
  { title: "Customizer Pages", url: "/admin/customizer-pages", icon: LayoutTemplate },
  { title: "Art Styles", url: "/admin/styles", icon: Palette },
  { title: "Coupons", url: "/admin/coupons", icon: Ticket },
  { title: "Credits", url: "/admin/credits", icon: CreditCard },
  { title: "Plan & Billing", url: "/admin/plan", icon: TrendingUp },
  { title: "Profit Insights", url: "/admin/insights", icon: Calculator },
  { title: "Settings", url: "/admin/settings", icon: Settings },
  { title: "Support", url: "/admin/support", icon: LifeBuoy },
  { title: "How To", url: "/admin/how-to", icon: BookOpen },
];

const platformMenuItems = [
  { title: "Operator Catalog", url: "/admin/platform/operator-catalog", icon: Package },
  { title: "Platform Catalog", url: "/admin/platform/catalog", icon: Globe },
  { title: "Product Intelligence", url: "/admin/platform/product-intelligence", icon: Activity },
  { title: "Shipping Coverage", url: "/admin/platform/shipping", icon: Truck },
  { title: "Design Studio", url: "/admin/catalogue-studio", icon: Shirt },
  { title: "Concept Board", url: "/admin/concept-board", icon: Lightbulb },
  { title: "Colour blanks", url: "/admin/catalogue-studio/colour-blanks", icon: Palette },
  { title: "Mockup refresh", url: "/admin/catalogue-studio/mockup-refresh", icon: Shirt },
  { title: "Catalogue import", url: "/admin/catalogue-import", icon: Upload },
  // Operator-only today (gated server-side by isMyPetSettingsShop, independently
  // of platform-admin access, so it can open to a merchant later on its own).
  { title: "My Pet Settings", url: "/admin/my-pet-settings", icon: Camera },
  { title: "Meta Pixel", url: "/admin/meta-pixel", icon: Activity },
  { title: "My Pet Runs", url: "/admin/my-pet-runs", icon: Camera },
  { title: "My Pet Source designs", url: "/admin/my-pet-source-designs", icon: Camera },
  { title: "Pricing Modeller", url: "/admin/platform/pricing-modeller", icon: CreditCard },
  { title: "Creator Marketplace", url: "/admin/platform/creators", icon: Users },
  { title: "Landing page", url: "/admin/platform/landing", icon: Megaphone },
  { title: "Terms of Use", url: "/admin/platform/terms", icon: Scale },
  { title: "Support tickets", url: "/admin/platform/support", icon: LifeBuoy },
  { title: "How To library", url: "/admin/platform/how-to", icon: BookOpen },
  { title: "Newsletter", url: "/admin/platform/newsletter", icon: Mail },
  { title: "Generation Health", url: "/admin/platform/generation-health", icon: BarChart3 },
  { title: "Provider API Keys", url: "/admin/platform/api-keys", icon: KeyRound },
  { title: "AOP Panel Mapper", url: "/admin/hoodie-template-mapper", icon: Shirt },
];

const customerLinks = [
  { title: "My Designs", url: "/designs", icon: Image },
  { title: "My Orders", url: "/orders", icon: ShoppingCart },
];

/** Routes where the customizer / gallery needs max desktop width. */
const WIDE_CONTENT_PREFIXES = [
  "/admin/create-product",
  "/admin/design-studio",
  "/admin/catalogue-studio/colour-blanks",
  "/admin/catalogue-studio/mockup-refresh",
  "/admin/concept-board",
  "/designs",
  "/my-designs",
] as const;

function prefersCollapsedSidebar(path: string): boolean {
  const bare = path.split("?")[0] || path;
  return WIDE_CONTENT_PREFIXES.some(
    (prefix) => bare === prefix || bare.startsWith(`${prefix}/`),
  );
}

export default function AdminLayout({ children }: AdminLayoutProps) {
  const { isAuthenticated, isLoading: authLoading, user, logout } = useAuth();
  const [location] = useLocation();
  const embedded = isShopifyEmbedded();
  const [outsideShopify] = useState(openedOutsideShopify);
  const catalogueStudioUrl = stagingCatalogueStudioUrl();
  const wideContent = prefersCollapsedSidebar(location);
  const [sidebarOpen, setSidebarOpen] = useState(() => !prefersCollapsedSidebar(location));

  // Generator Tester + My Designs / Design Studio: collapse for canvas space.
  // Other admin pages: expand again so navigation stays obvious.
  useEffect(() => {
    setSidebarOpen(!wideContent);
  }, [wideContent]);

  // In embedded Shopify Admin the Shopify JWT is the auth — enable regardless of app-level auth
  const { data: merchant, isLoading: merchantLoading } = useQuery<Merchant>({
    queryKey: ["/api/merchant"],
    enabled: isAuthenticated || embedded,
  });

  const { data: platformStatus } = useQuery<{ isPlatformAdmin: boolean; stagingBackend?: boolean }>({
    queryKey: ["/api/platform/admin/status"],
    enabled: isAuthenticated || embedded,
  });

  const { data: customizerPagesData } = useQuery<{ pages: CustomizerPage[] }>({
    queryKey: ["/api/appai/customizer-pages"],
    enabled: isAuthenticated || embedded,
    staleTime: 30_000,
  });

  if (outsideShopify) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6" data-testid="admin-open-from-shopify">
        <div className="max-w-lg space-y-3">
          <h1 className="text-xl font-semibold">Open this page from Shopify Admin</h1>
          <p className="text-sm text-muted-foreground">
            This tab has no shop session, so the studio cannot sign you in. Bookmark this admin link. It opens the staging store on the catalogue studio.
          </p>
          <a className="block text-sm break-all underline" href={catalogueStudioUrl}>
            {catalogueStudioUrl}
          </a>
        </div>
      </div>
    );
  }

  // Show skeleton while auth or (in embedded mode) merchant data is loading
  if (authLoading || (embedded && merchantLoading)) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Skeleton className="h-32 w-32 rounded-full" />
      </div>
    );
  }

  // Redirect only after /api/auth/user has settled. An unresolved session
  // stays on the skeleton above. A fast 401 from before App Bridge mints
  // its token is not a logout.
  if (!isAuthenticated && !embedded) {
    window.location.href = "/";
    return null;
  }

  // Call App Bridge navigate to keep the Shopify Admin URL bar in sync with wouter
  const handleNavClick = (path: string) => {
    const shopify = (window as any).shopify;
    if (shopify?.navigate) shopify.navigate(path);
  };

  const style = {
    "--sidebar-width": "16rem",
    "--sidebar-width-icon": "3rem",
  };

  return (
    <SidebarProvider
      style={style as React.CSSProperties}
      open={sidebarOpen}
      onOpenChange={setSidebarOpen}
      defaultOpen={!wideContent}
      className="h-svh"
    >
      <Sidebar collapsible="offcanvas">
        <SidebarHeader className="border-b px-4 py-3">
          <div className="flex items-center gap-2">
            <Store className="h-5 w-5 text-primary" />
            <span className="font-semibold text-sm">AI Art Studio</span>
          </div>
          <span className="text-xs text-muted-foreground mt-1">
            Merchant Portal
          </span>
        </SidebarHeader>
        <SidebarContent>
          <SidebarGroup>
            <SidebarGroupLabel>Menu</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {menuItems.map((item) => {
                  const isActive = location === item.url ||
                    (item.url !== "/admin" && location.startsWith(item.url));
                  return (
                    <SidebarMenuItem key={item.title}>
                      <SidebarMenuButton asChild data-active={isActive}>
                        <Link href={item.url} onClick={() => handleNavClick(item.url)}>
                          <item.icon className="h-4 w-4" />
                          <span>{item.title}</span>
                        </Link>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  );
                })}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
          {platformStatus?.isPlatformAdmin && (
            <SidebarGroup>
              <SidebarGroupLabel>Platform (operator)</SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu>
                  {platformMenuItems.map((item) => {
                    const isActive =
                      location === item.url || location.startsWith(item.url);
                    return (
                      <SidebarMenuItem key={item.title}>
                        <SidebarMenuButton asChild data-active={isActive}>
                          <Link href={item.url} onClick={() => handleNavClick(item.url)}>
                            <item.icon className="h-4 w-4" />
                            <span>{item.title}</span>
                          </Link>
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                    );
                  })}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          )}
          {import.meta.env.DEV && (
            <SidebarGroup>
              <SidebarGroupLabel>Dev tools</SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu>
                  <SidebarMenuItem>
                    <SidebarMenuButton asChild data-active={location.startsWith("/admin/aop-calibration-mapper")}>
                      <Link href="/admin/aop-calibration-mapper" onClick={() => handleNavClick("/admin/aop-calibration-mapper")}>
                        <Crosshair className="h-4 w-4" />
                        <span>AOP Calibration Mapper</span>
                      </Link>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          )}
          {customizerPagesData?.pages && customizerPagesData.pages.length > 0 && (
            <SidebarGroup>
              <SidebarGroupLabel>Customizer Pages</SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu>
                  {customizerPagesData.pages.map((page) => {
                    const pageUrl = `/admin/customizer-pages`;
                    const isActive = location === pageUrl;
                    return (
                      <SidebarMenuItem key={page.id}>
                        <SidebarMenuButton asChild data-active={isActive}>
                          <Link href={pageUrl} onClick={() => handleNavClick(pageUrl)}>
                            <Globe className="h-4 w-4" />
                            <span>{page.title}</span>
                          </Link>
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                    );
                  })}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          )}
          <SidebarGroup>
            <SidebarGroupLabel>Customer Pages</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {customerLinks.map((item) => (
                  <SidebarMenuItem key={item.title}>
                    <SidebarMenuButton asChild>
                      <Link href={item.url}>
                        <item.icon className="h-4 w-4" />
                        <span>{item.title}</span>
                      </Link>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        </SidebarContent>
        <SidebarFooter className="border-t p-4">
          <div className="flex flex-col gap-2">
            <div className="text-sm text-muted-foreground">
              {user?.firstName || user?.email}
            </div>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => logout()}
              className="justify-start"
              data-testid="button-logout"
            >
              <LogOut className="h-4 w-4 mr-2" />
              Logout
            </Button>
          </div>
        </SidebarFooter>
      </Sidebar>
      <SidebarInset className="overflow-hidden">
        {platformStatus?.isPlatformAdmin && platformStatus.stagingBackend ? (
          <div
            className="bg-amber-400 px-4 py-2 text-center text-sm font-semibold text-amber-950"
            data-testid="staging-backend-banner"
          >
            Running on STAGING backend
          </div>
        ) : null}
        <header className="flex items-center gap-4 border-b px-4 py-3 bg-background shrink-0">
          <SidebarTrigger
            data-testid="button-sidebar-toggle"
            title={sidebarOpen ? "Collapse sidebar" : "Expand sidebar"}
            aria-label={sidebarOpen ? "Collapse sidebar" : "Expand sidebar"}
          />
          <div className="flex-1" />
          {merchant?.storeName && (
            <span className="text-sm text-muted-foreground">
              {merchant.storeName}
            </span>
          )}
        </header>
        <div className={`flex-1 overflow-auto ${wideContent ? "p-3 md:p-4" : "p-6"}`}>
          {children}
        </div>
      </SidebarInset>

      <PrintifyNagModal />

      {/* Dev-only debug banner — remove or disable in production */}
      {import.meta.env.DEV && (
        <div
          style={{
            position: "fixed",
            bottom: 0,
            left: 0,
            right: 0,
            background: "#fef08a",
            color: "#713f12",
            fontSize: "11px",
            padding: "3px 8px",
            fontFamily: "monospace",
            zIndex: 9999,
            borderTop: "1px solid #ca8a04",
          }}
        >
          {(() => { const p = getShopifyParams(); return `[Studio Debug] embedded=${String(embedded)} | shop=${p.shop ?? "—"} | host=${p.host ? "present" : "—"} | path=${location}`; })()}
        </div>
      )}
    </SidebarProvider>
  );
}
