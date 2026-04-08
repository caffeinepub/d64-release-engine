import { useEffect, useRef } from "react";
import { useState } from "react";
import { Layout } from "./components/Layout";
import { SYMBOL_UNIVERSE } from "./data/symbolUniverse";
import {
  loadAll,
  loadFullSnapshot,
  saveSelectedSymbol,
  saveTopBoards,
} from "./engine/localCache";
import { metricsCollector } from "./engine/metricsCollector";
import { pollingEngine } from "./engine/pollingEngine";
import { runtimeHealthManager } from "./engine/runtimeHealthManager";
import {
  selectContinuationBuildCandidates,
  selectTopActionableCandidates,
  selectTopPressureCandidates,
} from "./engine/selectors";
import { watchlistManager } from "./engine/watchlistManager";
import { useD64Store } from "./store/d64Store";
import { BoardTab } from "./tabs/BoardTab";
import { DiagnosticsTab } from "./tabs/DiagnosticsTab";
import { EntryTab } from "./tabs/EntryTab";
import { RadarTab } from "./tabs/RadarTab";

type TabId = "board" | "radar" | "entry" | "diagnostics";

export default function App() {
  const [activeTab, setActiveTab] = useState<TabId>("board");
  const initSymbols = useD64Store((s) => s.initSymbols);
  const restoreFromCache = useD64Store((s) => s.restoreFromCache);
  const updateSymbol = useD64Store((s) => s.updateSymbol);
  const setSelectedSymbol = useD64Store((s) => s.setSelectedSymbol);
  const selectedSymbol = useD64Store((s) => s.selectedSymbol);
  const restoredRef = useRef(false);
  const boardSaveIntervalRef = useRef<ReturnType<typeof setInterval> | null>(
    null,
  );

  useEffect(() => {
    // Step 1: Initialize symbols
    initSymbols(SYMBOL_UNIVERSE);

    // Step 2: Initialize support modules
    // symbolUniverseRegistry auto-initializes from SYMBOL_UNIVERSE on import
    // watchlistManager auto-loads on access, but explicit call is cleaner
    watchlistManager.loadFromStorage();
    // metricsCollector and runtimeHealthManager are singletons, no init needed
    void metricsCollector;
    void runtimeHealthManager;

    // Step 3: Restore local cache snapshot before polling starts
    if (!restoredRef.current) {
      restoredRef.current = true;
      try {
        const snapshot = loadAll();
        restoreFromCache(snapshot.selectedSymbol, snapshot.radarEvents);
        if (snapshot.selectedSymbol) {
          setSelectedSymbol(snapshot.selectedSymbol);
        }

        // Warm start: restore stable symbol snapshots from fullSnapshot
        const fullSnapshot = loadFullSnapshot();
        const symbolSnapshots = fullSnapshot?.symbolSnapshots;
        if (symbolSnapshots && Object.keys(symbolSnapshots).length > 0) {
          const symbolSet = new Set(SYMBOL_UNIVERSE);
          for (const [sym, snap] of Object.entries(symbolSnapshots)) {
            if (!symbolSet.has(sym)) continue;
            // Restore last state, coefficients, price as a warm start
            updateSymbol(sym, {
              state: snap.lastState,
              entryCoeff: snap.lastCoefficients.entry,
              holdCoeff: snap.lastCoefficients.hold,
              exitCoeff: snap.lastCoefficients.exit,
              continuationCoeff: snap.lastCoefficients.continuation,
              price: snap.lastPrice,
            });
          }
        }
      } catch {
        // Local cache unavailable — proceed with fresh state
      }
    }

    // Step 4: Start polling engine
    pollingEngine.start();

    // Step 5: Periodic top-board save (every 30s)
    boardSaveIntervalRef.current = setInterval(() => {
      const symbols = useD64Store.getState().symbols;
      const pressure = selectTopPressureCandidates(symbols, 10).map(
        (s) => s.symbol,
      );
      const actionable = selectTopActionableCandidates(symbols, 10).map(
        (s) => s.symbol,
      );
      const continuation = selectContinuationBuildCandidates(symbols, 10).map(
        (s) => s.symbol,
      );
      saveTopBoards({ pressure, actionable, continuation });
    }, 30_000);

    return () => {
      // Flush final state before stopping
      pollingEngine.stop();
      if (boardSaveIntervalRef.current) {
        clearInterval(boardSaveIntervalRef.current);
        boardSaveIntervalRef.current = null;
      }
    };
  }, [initSymbols, restoreFromCache, setSelectedSymbol, updateSymbol]);

  // Persist selected symbol whenever it changes
  useEffect(() => {
    saveSelectedSymbol(selectedSymbol);
  }, [selectedSymbol]);

  const handleTabChange = (tab: string) => {
    setActiveTab(tab as TabId);
  };

  return (
    <Layout activeTab={activeTab} onTabChange={handleTabChange}>
      {activeTab === "board" && (
        <BoardTab onNavigateToEntry={() => setActiveTab("entry")} />
      )}
      {activeTab === "radar" && <RadarTab />}
      {activeTab === "entry" && <EntryTab />}
      {activeTab === "diagnostics" && <DiagnosticsTab />}
    </Layout>
  );
}
