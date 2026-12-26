"use client";

import { signOut } from "@/app/actions/auth";
import { GradientBackground } from "@/components/gpu/GradientBackground";
import { LISTING_CONTAINER } from "@/components/productCard/listing-layout";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/store/zustand";
import { useTranslations } from "next-intl";
import { useRouter, useSearchParams } from "next/navigation";
import React from "react";
import NavbarActions from "./NavbarActions";
import NavbarLogo from "./NavbarLogo";
import SearchBar from "./SearchBar";
import { CategoryNavigation } from "./organisms";
import type { NavbarProps } from "./types";

import { CATEGORIES } from "@/constants/categories";
import { PATH } from "@/utils";

/**
 * Navbar Component - Airbnb Pattern Implementation
 * Uses CSS Scroll-State sticky elevation (no React scroll-Y listener re-renders).
 */
function Navbar({
  userId,
  isAuth,
  isAdmin = false,
  productType,
  onProductTypeChange,
  imgUrl = "",
  firstName = "",
  secondName = "",
  email = "",
  signalOfNewMessage = [],
  mapMode = false,
  showCategoryBar = true,
  initialUnreadCount = 0,
}: NavbarProps) {
  const _t = useTranslations();

  /**
   * Logout, without `useAuth()`.
   *
   * `useAuth` opens a browser Supabase client and subscribes to auth changes so
   * it can hold live session state. In the navbar that subscription bought
   * nothing: the wrapper already receives `initialUser` and `initialIsAdmin`
   * from the server, `signOut()` revalidates the tree so the shell re-renders
   * with the new props, and the only other thing this needed was clearing the
   * auth store. So the navbar used to put the browser Supabase client — 245 KB
   * raw / 66 KB gzip, the single largest thing in the first-load bundle — into
   * the root layout of every route, including the static legal pages.
   *
   * Sign-in and sign-out are both navigations, so there is no window in which
   * the navbar's identity can be stale.
   */
  const logout = async () => {
    try {
      await signOut();
    } finally {
      useAuthStore.getState().reset();
    }
  };

  const router = useRouter();
  const searchParams = useSearchParams();
  const routeCategory = productType.toLowerCase() || "food";
  const activeCategory =
    searchParams.get("type") === "all" ? "all" : routeCategory === "business" ? "organisation" : routeCategory;

  // Get category translations
  const tCategories = useTranslations("categories");

  // Translate category labels — React Compiler handles memoization
  const translatedCategories = CATEGORIES.map((cat) => ({
    id: cat.id,
    // Extract key from "categories.food" -> "food"
    label: tCategories(cat.labelKey.replace("categories.", "")),
    icon: cat.icon,
  }));

  // Navigation handlers - React Compiler optimizes these
  const handleLogoClick = () => {
    onProductTypeChange("food");
    router.push(PATH.mainFood);
  };

  const handleCategoryChange = (categoryId: string) => {
    const routeName = categoryId.toLowerCase();
    onProductTypeChange(categoryId);

    // Forum, Challenge and Foodwastelytics have their own routes without map views
    if (routeName === "forum" || routeName === "challenge" || routeName === "foodwastelytics") {
      const keyword = routeName === "challenge" ? searchParams.get("key_word") : null;
      router.push(`/${routeName}${keyword ? `?${new URLSearchParams({ key_word: keyword })}` : ""}`);
      return;
    }

    const params = new URLSearchParams(searchParams.toString());
    params.delete("type");
    const query = params.toString();
    const targetRoute = `/${routeName}${query ? `?${query}` : ""}`;

    if (mapMode) {
      router.push(`/map/${routeName}`);
    } else {
      router.push(targetRoute);
    }
  };

  const handleSearchClick = () => {
    window.scrollTo({
      top: 0,
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    });
  };

  const handleNavigateToMyLists = () => router.push(PATH.myListingsPage);
  const handleNavigateToAccountSettings = () => router.push(PATH.settingsPage);
  const handleNavigateToMyMessages = () => router.push("/chat");
  const handleNavigateToAboutUs = () => router.push(PATH.aboutUsPage);
  const handleNavigateToHelp = () => router.push("/help");
  const handleNavigateToLogout = async () => await logout();
  const handleNavigateToDashboard = () => router.push("/admin");

  return (
    <>
      {/* SINGLE MERGED NAVBAR - z-40 keeps z-50 modals/drawers above header chrome */}
      <header className="navbar sticky top-0 z-40 isolate w-full [container-name:site-navbar] [container-type:scroll-state]">
        <div className="navbar-stuck-surface relative border-b border-border/50 bg-background shadow-2xs transition-shadow duration-300 motion-reduce:transition-none">
          <GradientBackground />
          {/* Stable primary row; search moves below the actions on smaller screens. */}
          <div
            className={cn(
              LISTING_CONTAINER,
              "relative z-20 grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-2.5 py-2.5 sm:gap-x-6 lg:grid-cols-[auto_minmax(0,1fr)_auto] lg:py-3",
            )}
          >
            {/* Keep the logo and actions outside the scrollable category region. */}
            <div className="shrink-0">
              <NavbarLogo onNavigate={handleLogoClick} />
            </div>

            <div className="col-start-2 row-start-1 flex shrink-0 justify-end lg:col-start-3">
              <NavbarActions
                isAuth={isAuth}
                isAdmin={isAdmin}
                userId={userId}
                imgUrl={imgUrl}
                firstName={firstName}
                secondName={secondName}
                email={email}
                signalOfNewMessage={signalOfNewMessage}
                initialUnreadCount={initialUnreadCount}
                onNavigateToMyLists={handleNavigateToMyLists}
                onNavigateToLogout={handleNavigateToLogout}
                onNavigateToAccSettings={handleNavigateToAccountSettings}
                onNavigateToHelp={handleNavigateToHelp}
                onNavigateToAboutUs={handleNavigateToAboutUs}
                onNavigateToMyMessages={handleNavigateToMyMessages}
                onNavigateToDashboard={handleNavigateToDashboard}
              />
            </div>
            {activeCategory !== "foodwastelytics" && activeCategory !== "forum" && (
              <div className="col-span-2 row-start-2 w-full min-w-0 max-w-[720px] justify-self-center lg:col-span-1 lg:col-start-2 lg:row-start-1">
                <SearchBar key={activeCategory} onSearchClick={handleSearchClick} defaultCategory={activeCategory} />
              </div>
            )}
          </div>
          {showCategoryBar && (
            <div className="border-t border-border/60">
              <div className={cn(LISTING_CONTAINER, "flex items-center")}>
                <div className="min-w-0 flex-1">
                  <CategoryNavigation
                    categories={translatedCategories}
                    activeCategory={activeCategory}
                    onCategoryChange={handleCategoryChange}
                    className="gap-2.5 py-1.5 sm:gap-4"
                  />
                </div>
              </div>
            </div>
          )}
        </div>
      </header>
    </>
  );
}

export default Navbar;
