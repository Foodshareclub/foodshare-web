"use client";

/**
 * AdminSidebar - Persistent navigation sidebar for admin pages
 * Enhanced with CRM navigation, improved UX, and mobile drawer support
 */

import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import {
  BarChart3,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Folder,
  Gauge,
  LayoutDashboard,
  Mail,
  Menu,
  Send,
  Settings,
  ShieldAlert,
  Sparkles,
  Target,
  Timer,
  TrendingUp,
  UserCircle,
  Users,
  Workflow,
  Zap,
} from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";

interface NavGroup {
  label: string;
  items: NavItem[];
}

interface NavItem {
  href: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  badge?: string;
}

const NAV_GROUPS: NavGroup[] = [
  {
    label: "overview",
    items: [
      { href: "/admin", label: "dashboard", icon: LayoutDashboard },
      { href: "/admin/ai-insights", label: "ai_insights", icon: Sparkles },
      { href: "/admin/ai-insights/reviews", label: "reviews", icon: Zap, badge: "new" },
      { href: "/admin/ai-insights/repos", label: "repos", icon: Folder, badge: "" },
      { href: "/admin/analytics", label: "analytics", icon: TrendingUp },
      { href: "/admin/performance", label: "performance", icon: Gauge },
    ],
  },
  {
    label: "content",
    items: [
      { href: "/admin/listings", label: "listings", icon: ClipboardList },
      { href: "/admin/moderation", label: "moderation_queue", icon: ShieldAlert },
      { href: "/admin/moderation-sla", label: "moderation_sla", icon: Timer },
      { href: "/admin/reports", label: "reports", icon: BarChart3 },
    ],
  },
  {
    label: "crm",
    items: [
      { href: "/admin/crm", label: "customers", icon: UserCircle },
      { href: "/admin/users", label: "users", icon: Users },
    ],
  },
  {
    label: "email_marketing",
    items: [
      { href: "/admin/email", label: "email_crm", icon: Mail },
      { href: "/admin/email/campaigns", label: "campaigns", icon: Send },
      { href: "/admin/email/automation", label: "automation", icon: Workflow },
      { href: "/admin/email/audience", label: "audience", icon: Target },
    ],
  },
];

/**
 * Shared navigation content used by both desktop sidebar and mobile drawer
 */
function AdminNavContent({ collapsed = false, onNavigate }: { collapsed?: boolean; onNavigate?: () => void }) {
  const pathname = usePathname();
  const t = useTranslations();

  const isActive = (href: string) => {
    if (href === "/admin") return pathname === "/admin";
    if (href.startsWith("/admin/email/")) {
      return pathname === href;
    }
    if (href === "/admin/email") {
      return pathname === "/admin/email";
    }
    return pathname.startsWith(href);
  };

  return (
    <>
      <ScrollArea className="flex-1">
        <nav className="p-2 space-y-4">
          {NAV_GROUPS.map((group) => (
            <div key={group.label}>
              {!collapsed && (
                <p className="px-3 py-1.5 text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">
                  {t(group.label)}
                </p>
              )}
              <div className="space-y-0.5">
                {group.items.map((item) => {
                  const Icon = item.icon;
                  const active = isActive(item.href);
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      onClick={onNavigate}
                      className={cn(
                        "flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-all duration-200",
                        collapsed && "justify-center px-2",
                        active
                          ? "bg-primary text-primary-foreground shadow-sm shadow-primary/20"
                          : "text-muted-foreground hover:bg-muted/80 hover:text-foreground",
                      )}
                      title={collapsed ? t(item.label) : undefined}
                    >
                      <Icon className="h-4 w-4 flex-shrink-0" />
                      {!collapsed && <span className="truncate">{t(item.label)}</span>}
                      {!collapsed && item.badge && (
                        <span className="ms-auto text-[10px] px-1.5 py-0.5 rounded-full bg-primary/10 text-primary font-medium">
                          {item.badge}
                        </span>
                      )}
                    </Link>
                  );
                })}
              </div>
              {!collapsed && <Separator className="mt-3 opacity-50" />}
            </div>
          ))}
        </nav>
      </ScrollArea>

      {/* Footer */}
      <div className="p-2 border-t border-border/50">
        <Link
          href="/settings"
          onClick={onNavigate}
          className={cn(
            "flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium transition-all duration-200",
            collapsed && "justify-center px-2",
            "text-muted-foreground hover:bg-muted/80 hover:text-foreground",
          )}
          title={collapsed ? t("settings") : undefined}
        >
          <Settings className="h-4 w-4 flex-shrink-0" />
          {!collapsed && <span>{t("settings")}</span>}
        </Link>
      </div>
    </>
  );
}

/**
 * Desktop sidebar - hidden on mobile
 */
export function AdminSidebar() {
  const [collapsed, setCollapsed] = useState(false);

  return (
    <aside
      className={cn(
        "hidden md:flex h-screen sticky top-0 bg-background/95 backdrop-blur-sm border-e border-border/50 flex-col transition-all duration-300",
        collapsed ? "w-16" : "w-60",
      )}
    >
      {/* Header */}
      <div className="p-4 border-b border-border/50 flex items-center justify-between">
        {!collapsed && (
          <div className="flex items-center gap-2">
            <div className="h-8 w-8 rounded-lg bg-primary/10 flex items-center justify-center">
              <LayoutDashboard className="h-4 w-4 text-primary" />
            </div>
            <span className="font-semibold text-foreground">Admin</span>
          </div>
        )}
        <Button
          variant="ghost"
          size="icon"
          onClick={() => setCollapsed(!collapsed)}
          className="h-8 w-8 hover:bg-muted/80"
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        >
          {collapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
        </Button>
      </div>

      <AdminNavContent collapsed={collapsed} />
    </aside>
  );
}

/**
 * Mobile header with drawer - visible only on mobile
 */
export function AdminMobileHeader() {
  const [open, setOpen] = useState(false);

  return (
    <div className="md:hidden flex items-center justify-between p-4 border-b border-border/50 bg-background/95 backdrop-blur-sm sticky top-0 z-40">
      <div className="flex items-center gap-2">
        <div className="h-8 w-8 rounded-lg bg-primary/10 flex items-center justify-center">
          <LayoutDashboard className="h-4 w-4 text-primary" />
        </div>
        <span className="font-semibold text-foreground">Admin</span>
      </div>

      <Sheet open={open} onOpenChange={setOpen}>
        <SheetTrigger asChild>
          <Button variant="ghost" size="icon" className="h-9 w-9" aria-label="Open navigation menu">
            <Menu className="h-5 w-5" />
          </Button>
        </SheetTrigger>
        <SheetContent side="left" className="w-72 p-0">
          <SheetHeader className="p-4 border-b border-border/50">
            <SheetTitle className="flex items-center gap-2">
              <div className="h-8 w-8 rounded-lg bg-primary/10 flex items-center justify-center">
                <LayoutDashboard className="h-4 w-4 text-primary" />
              </div>
              <span>Admin Panel</span>
            </SheetTitle>
          </SheetHeader>
          <div className="flex flex-col h-[calc(100%-73px)]">
            <AdminNavContent onNavigate={() => setOpen(false)} />
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}
