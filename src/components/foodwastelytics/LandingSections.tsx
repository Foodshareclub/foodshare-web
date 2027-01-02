"use client";

import { MacroIndicatorsSection } from "./landing-sections/macro-indicators";
import { PlanetaryBoundariesSection } from "./landing-sections/planetary-boundaries";
import { SupplyChainFlowSection } from "./landing-sections/supply-chain-flow";
import { RegionalBenchmarksSection } from "./landing-sections/regional-benchmarks";
import { CommodityMatrixSection } from "./landing-sections/commodity-matrix";
import { SdgModelerSection } from "./landing-sections/sdg-modeler";
import { PolicyInterventionsSection } from "./landing-sections/policy-interventions";
import { AiAdvisorSection } from "./landing-sections/ai-advisor";
import type { LandingSectionsProps } from "./landing-sections/types";

export function FoodwastelyticsLanding({
  selectedStageId,
  onSelectStageId,
  activeStage,
  regionalViewMode,
  onChangeRegionalViewMode,
  filteredRegions,
  targetReductionPct,
  onChangeTargetReductionPct,
  simulatedReductionMetrics,
  chatMessages,
  chatInput,
  isChatLoading,
  onSetChatInput,
  onSendChatMessage,
  onClearChat,
}: LandingSectionsProps) {
  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-10 w-full flex-1 space-y-16">
      {/* SECTION 1: MACRO INDICATORS BENTO GRID */}
      <MacroIndicatorsSection />

      {/* SECTION 2: PLANETARY BOUNDARIES & HUMANITARIAN IMPACT */}
      <PlanetaryBoundariesSection />

      {/* SECTION 3: FARM-TO-FORK SUPPLY CHAIN LOSS FLOW */}
      <SupplyChainFlowSection
        selectedStageId={selectedStageId}
        onSelectStageId={onSelectStageId}
        activeStage={activeStage}
      />

      {/* SECTION 4: UNEP REGIONAL BENCHMARKS */}
      <RegionalBenchmarksSection
        regionalViewMode={regionalViewMode}
        onChangeRegionalViewMode={onChangeRegionalViewMode}
        filteredRegions={filteredRegions}
      />

      {/* SECTION 5: COMMODITY VULNERABILITY MATRIX & PARADOX */}
      <CommodityMatrixSection />

      {/* SECTION 6: UN SDG 12.3 2030 HALVING SCENARIO MODELER */}
      <SdgModelerSection
        targetReductionPct={targetReductionPct}
        onChangeTargetReductionPct={onChangeTargetReductionPct}
        simulatedReductionMetrics={simulatedReductionMetrics}
      />

      {/* SECTION 7: HIGH-IMPACT POLICY INTERVENTIONS */}
      <PolicyInterventionsSection />

      {/* SECTION 8: GLOBAL AI INTELLIGENCE ADVISOR */}
      <AiAdvisorSection
        chatMessages={chatMessages}
        chatInput={chatInput}
        isChatLoading={isChatLoading}
        onSetChatInput={onSetChatInput}
        onSendChatMessage={onSendChatMessage}
        onClearChat={onClearChat}
      />
    </div>
  );
}
