import type { PluginAlpApi } from "./reference-api.js";
import { createContext, useContext, type ReactNode } from "react";

const AlpApiContext = createContext<PluginAlpApi | null>(null);

export function useAlpContextValue(): PluginAlpApi | null {
  return useContext(AlpApiContext);
}

export function AlpApiProvider({ children, alp }: { children: ReactNode; alp: PluginAlpApi }) {
  return <AlpApiContext.Provider value={alp}>{children}</AlpApiContext.Provider>;
}

export function useAlp(): PluginAlpApi {
  const alp = useAlpContextValue();
  if (!alp) throw new Error("useAlp must run inside a contributed plugin surface");
  return alp;
}
