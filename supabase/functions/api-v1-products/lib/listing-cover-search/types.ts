/** Types shared by the listing cover search modules. */

export type RelevanceResult = { decision: unknown; model: string };
export type Studio = { url: string; apiKey: string; model: string };

export interface ReferenceCandidate {
  pageId: number;
  title: string;
  caption: string;
  imageUrl: string;
  sourcePageUrl: string;
  license: "CC0" | "Public domain";
  licenseUrl: string;
  artist: string;
}
export interface ReferenceMatch {
  candidate: ReferenceCandidate;
  query: string;
  confidence: number;
  scope: "subject" | "category";
  model: string;
}
