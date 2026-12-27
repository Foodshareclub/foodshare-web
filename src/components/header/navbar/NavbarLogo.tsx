import { cn } from "@/lib/utils";
import { PATH } from "@/utils";
import Image from "next/image";
import { useRouter } from "next/navigation";
import React from "react";

interface NavbarLogoProps {
  onNavigate?: () => void;
  isCompact?: boolean;
}

export default function NavbarLogo({ onNavigate, isCompact = false }: NavbarLogoProps) {
  const router = useRouter();

  const handleClick = () => {
    if (onNavigate) {
      onNavigate();
    } else {
      router.push(PATH.mainFood);
    }
  };

  return (
    <button
      type="button"
      onClick={handleClick}
      className={cn(
        "flex min-h-12 min-w-12 items-center gap-3 cursor-pointer motion-reduce:transition-none motion-reduce:transform-none",
        "transition-all duration-200 ease-in-out",
        "hover:opacity-80 hover:scale-[1.02]",
        "active:scale-[0.98]",
        "focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 rounded-lg",
      )}
      aria-label="Go to homepage"
    >
      <Image
        src="/app-logo.png"
        alt="Foodshare logo"
        width={isCompact ? 36 : 40}
        height={isCompact ? 36 : 40}
        className={cn(
          "rounded-full object-cover shadow-sm shadow-primary/30 ring-1 ring-white/25 transition-all duration-300 ease-[cubic-bezier(0.4,0,0.2,1)] motion-reduce:transition-none",
          isCompact ? "w-9 h-9" : "w-10 h-10",
        )}
        priority
      />
      <span
        className={cn(
          "font-display hidden sm:block font-extrabold text-primary tracking-[-0.03em]",
          "transition-all duration-300 ease-[cubic-bezier(0.4,0,0.2,1)] motion-reduce:transition-none",
          isCompact ? "text-[22px]" : "text-[26px]",
        )}
      >
        Foodshare
      </span>
    </button>
  );
}
