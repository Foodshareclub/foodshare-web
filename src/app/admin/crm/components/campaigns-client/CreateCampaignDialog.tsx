"use client";

import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export function CreateCampaignDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useTranslations();

  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("create_campaign")}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4 py-4">
          <div className="space-y-2">
            <label htmlFor="campaign-name" className="text-sm font-medium">
              {t("campaign_name")}
            </label>
            <Input id="campaign-name" placeholder={t("enter_campaign_name")} />
          </div>
          <div className="space-y-2">
            <label htmlFor="campaign-subject" className="text-sm font-medium">
              {t("subject_line")}
            </label>
            <Input id="campaign-subject" placeholder={t("enter_subject")} />
          </div>
          <div className="space-y-2">
            <label htmlFor="campaign-type" className="text-sm font-medium">
              {t("campaign_type")}
            </label>
            <Select defaultValue="newsletter">
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="newsletter">{t("newsletter")}</SelectItem>
                <SelectItem value="announcement">{t("announcement")}</SelectItem>
                <SelectItem value="promotional">{t("promotional")}</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button>{t("create")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
