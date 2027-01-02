import { BRAND, buildEmail, greeting, highlightBox, paragraph } from "./template-components.ts";

// ============================================================================
// Template: New Listing Nearby
// ============================================================================

export interface NewListingParams {
  recipientName: string;
  listingTitle: string;
  listingDescription?: string;
  listingAddress?: string;
  posterName: string;
  listingUrl: string;
  listingType?: string;
  listingEmoji?: string;
}

export function newListingTemplate(
  params: NewListingParams,
): { subject: string; html: string } {
  const emoji = params.listingEmoji || "🍎";
  const listingType = params.listingType || "food";
  const shortDesc = params.listingDescription
    ? params.listingDescription.length > 150
      ? params.listingDescription.substring(0, 150) + "..."
      : params.listingDescription
    : "";

  const listingBox = `
    <p style="font-size: 20px; font-weight: 700; margin: 0 0 12px; color: ${BRAND.textPrimary};">${emoji} ${params.listingTitle}</p>
    ${
    params.listingAddress
      ? `<p style="margin: 0 0 8px; color: ${BRAND.textMuted}; font-size: 14px;">📍 ${params.listingAddress}</p>`
      : ""
  }
    ${
    shortDesc
      ? `<p style="margin: 12px 0 0; font-size: 15px; line-height: 1.6; color: ${BRAND.textSecondary};">${shortDesc}</p>`
      : ""
  }
    <p style="margin: 12px 0 0; color: ${BRAND.textLight}; font-size: 14px;">Posted by <strong style="color: ${BRAND.textSecondary};">${params.posterName}</strong></p>
  `;

  const content = `
    ${greeting(params.recipientName)}
    ${paragraph(`Great news! A new ${listingType} listing is available near you:`)}
    ${highlightBox(listingBox)}
    ${paragraph("Don't miss out – items go fast! 🏃‍♂️", "0")}
  `;

  return {
    subject: `${emoji} New ${listingType} available: ${params.listingTitle}`,
    html: buildEmail({
      title: "New Listing Near You! 📍",
      subtitle: `${params.listingTitle} is now available`,
      content,
      cta: { text: "View Listing", url: params.listingUrl, emoji: "👀" },
    }),
  };
}
