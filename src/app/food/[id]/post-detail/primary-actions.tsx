"use client";

import { ReportPostDialog } from "@/components/reports";
import { Button } from "@/components/ui/button";
import type { InitialProductStateType } from "@/types/product.types";
import { Flag } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";

interface PrimaryActionsProps {
  post: InitialProductStateType;
  canEdit: boolean;
  isAdmin: boolean;
  isOwner: boolean;
  isAuth: boolean;
  onEditPost: () => void;
  onContactSharer: () => void;
}

export function PrimaryActions({
  post,
  canEdit,
  isAdmin,
  isOwner,
  isAuth,
  onEditPost,
  onContactSharer,
}: PrimaryActionsProps) {
  const t = useTranslations();

  return canEdit ? (
    <>
      <Button onClick={onEditPost} variant="brand" size="xl" className="min-w-0 flex-1 font-semibold">
        {isAdmin && !isOwner ? `${t("edit_listing")} (Admin)` : t("edit_listing")}
      </Button>
      {isOwner && (
        <Button asChild variant="outline" size="xl" className="shrink-0">
          <Link href="/user-listings">{t("my_listings")}</Link>
        </Button>
      )}
    </>
  ) : (
    <>
      <Button
        onClick={onContactSharer}
        variant="brand"
        size="xl"
        className="min-w-0 flex-1 font-semibold active:scale-[0.98]"
      >
        {isAuth ? t("contact_sharer") : t("login_to_contact")}
      </Button>
      {isAuth && (
        <ReportPostDialog
          postId={post.id}
          postName={post.post_name}
          trigger={
            <Button
              variant="outline"
              size="icon-lg"
              className="shrink-0 text-muted-foreground hover:text-destructive"
              aria-label={t("report_post")}
            >
              <Flag />
            </Button>
          }
        />
      )}
    </>
  );
}
