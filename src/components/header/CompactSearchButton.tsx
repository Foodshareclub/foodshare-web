import { SearchIcon } from "@/utils/icons";
import { useTranslations } from "next-intl";
import React from "react";

type CompactSearchButtonProps = {
  onClick: () => void;
};

export default function CompactSearchButton({ onClick }: CompactSearchButtonProps) {
  const t = useTranslations();
  return (
    <button
      type="button"
      className="glass flex min-h-11 w-full min-w-0 cursor-pointer items-center gap-2 rounded-3xl px-3 py-2 transition-all duration-200 ease-in-out hover:scale-[1.02] hover:shadow-md motion-reduce:transition-none motion-reduce:hover:scale-100 md:min-w-[180px]"
      onClick={onClick}
    >
      <div className="flex items-center gap-2">
        <SearchIcon className="text-lg text-muted-foreground" />
        <span className="hidden md:block text-sm text-muted-foreground font-medium truncate">{t("search")}</span>
      </div>
    </button>
  );
}
