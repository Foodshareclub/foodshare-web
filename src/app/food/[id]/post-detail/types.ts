import type { AuthUser } from "@/lib/data/auth";
import type { InitialProductStateType } from "@/types/product.types";
import type { ReactNode } from "react";

export interface PostDetailContentProps {
  post: InitialProductStateType;
  user: AuthUser | null;
  isAdmin?: boolean;
  isModal?: boolean;
  /** Interactive map rendered inside the location section. */
  locationSlot?: ReactNode;
}
