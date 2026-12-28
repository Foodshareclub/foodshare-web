import type { ChatMessage } from "@/lib/foodlytics/types";
import type { RegionalMetric, SdgSimulationMetrics, SupplyChainStage } from "@/lib/foodwastelytics/types";

export interface LandingSectionsProps {
  selectedStageId: string;
  onSelectStageId: (id: string) => void;
  activeStage: SupplyChainStage;
  regionalViewMode: "perCapita" | "totalMass";
  onChangeRegionalViewMode: (mode: "perCapita" | "totalMass") => void;
  filteredRegions: RegionalMetric[];
  targetReductionPct: number;
  onChangeTargetReductionPct: (pct: number) => void;
  simulatedReductionMetrics: SdgSimulationMetrics;
  chatMessages: ChatMessage[];
  chatInput: string;
  isChatLoading: boolean;
  onSetChatInput: (value: string) => void;
  onSendChatMessage: (text: string) => Promise<void>;
  onClearChat: () => void;
}
