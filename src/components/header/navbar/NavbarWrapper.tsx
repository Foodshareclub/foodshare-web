"use client";

import type { CustomRoomType } from "@/api/chatAPI";
import Navbar from "@/components/header/navbar/Navbar";
import { CATEGORIES } from "@/constants/categories";
import type { AuthUser } from "@/lib/data/auth";
import { dbToUrlType, urlToDbType } from "@/utils/categoryMapping";
import { usePathname } from "next/navigation";
import { useState } from "react";

interface NavbarWrapperProps {
  defaultProductType?: string;
  /** Initial user data from server (required for SSR) */
  initialUser?: AuthUser | null;
  /** Initial admin status from server */
  initialIsAdmin?: boolean;
  /** Initial profile data from server */
  initialProfile?: {
    first_name?: string | null;
    second_name?: string | null;
    avatar_url?: string | null;
    email?: string | null;
  } | null;
  /** Unread message rooms from server */
  unreadRooms?: CustomRoomType[];
}

/**
 * Client-side wrapper for Navbar
 * Receives all data as props from Server Components
 * No TanStack Query - data is fetched on the server
 */
export function NavbarWrapper({
  defaultProductType = "food",
  initialUser,
  initialIsAdmin = false,
  initialProfile,
  unreadRooms = [],
}: NavbarWrapperProps) {
  const pathname = usePathname();
  const path = pathname?.split("/")[1] || "food";
  const validCategory = CATEGORIES.find(({ id }) => id === path || dbToUrlType(urlToDbType(id)) === path);
  const [productType, setProductType] = useState<string>(validCategory?.id ?? defaultProductType);

  // Keep the selector in sync with direct navigation and browser history.
  if (validCategory && validCategory.id !== productType) {
    setProductType(validCategory.id);
  }

  // Don't render navbar on map pages - MapClient renders its own navbar
  if (pathname?.startsWith("/map")) {
    return null;
  }

  // Keep the category strip on top-level discovery feeds while hiding it on focused
  // detail, creation, settings, auth, and legal routes so content leads immediately.
  const segments = pathname?.split("/").filter(Boolean) ?? [];
  const isTopLevelFeed = segments.length === 0 || (segments.length === 1 && Boolean(validCategory));
  const showCategoryBar = isTopLevelFeed;

  // Identity comes from the server. This used to layer `useAuth()` on top for
  // "real-time updates", which pulled the browser Supabase client into the
  // root layout of every route to mirror state the server had already resolved
  // in the same request. Sign-in and sign-out are navigations, so a re-render
  // always follows the change.
  const userId = initialUser?.id || "";

  // Use server-provided profile data
  const serverProfile = initialUser?.profile || initialProfile;

  const effectiveAvatarUrl = serverProfile?.avatar_url || "";
  const effectiveFirstName = serverProfile?.first_name || "";
  const effectiveSecondName = serverProfile?.second_name || "";
  const effectiveEmail = serverProfile?.email || "";

  const effectiveIsAuth = !!initialUser;
  const isAdmin = initialIsAdmin;

  const handleRouteChange = (_route: string) => {
    // Navigation is handled directly by Navbar.handleCategoryChange
    // This callback is kept for API compatibility
  };

  const handleProductTypeChange = (type: string) => {
    setProductType(type);
  };

  return (
    <Navbar
      userId={userId || initialUser?.id || ""}
      isAuth={effectiveIsAuth}
      isAdmin={isAdmin}
      productType={productType}
      onRouteChange={handleRouteChange}
      onProductTypeChange={handleProductTypeChange}
      imgUrl={effectiveAvatarUrl}
      firstName={effectiveFirstName}
      secondName={effectiveSecondName}
      email={effectiveEmail}
      signalOfNewMessage={unreadRooms}
      showCategoryBar={showCategoryBar}
    />
  );
}
