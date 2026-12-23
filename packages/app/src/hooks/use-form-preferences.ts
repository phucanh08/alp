import { createContext, createElement, useCallback, useContext, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  DEFAULT_FORM_PREFERENCES,
  mergeProviderPreferences,
  type FormPreferences,
  type ProviderPreferences,
} from "@/create-agent-preferences/preferences";
import {
  createAgentPreferencesService,
  type FormPreferenceUpdate,
} from "@/create-agent-preferences/service";

const FORM_PREFERENCES_QUERY_KEY = ["form-preferences"];

/** What the form reads and writes remembered choices through; the chat's own store by default. */
export interface FormPreferencesBackend {
  load(): Promise<FormPreferences>;
  update(update: FormPreferenceUpdate): Promise<FormPreferences>;
}

interface FormPreferencesScope {
  /** Names the backend; two scopes with different keys never share a cached value. */
  key: string;
  backend: FormPreferencesBackend;
}

const FormPreferencesScopeContext = createContext<FormPreferencesScope | null>(null);

/**
 * Everything below reads and writes its remembered choices (last provider, model, mode, option
 * values) from `backend` instead of the chat's. A Bot's composer is one: its picks must not move
 * the choices a new chat opens with, and a new chat's must not move the Bot's.
 */
export function FormPreferencesScopeProvider(props: {
  scopeKey: string;
  backend: FormPreferencesBackend;
  children: ReactNode;
}) {
  const { scopeKey, backend, children } = props;
  const value = scopeFor(scopeKey, backend);
  return createElement(FormPreferencesScopeContext.Provider, { value }, children);
}

const scopes = new Map<string, FormPreferencesScope>();

// One object per key, so the context value is stable across renders.
function scopeFor(key: string, backend: FormPreferencesBackend): FormPreferencesScope {
  const known = scopes.get(key);
  if (known && known.backend === backend) return known;
  const created = { key, backend };
  scopes.set(key, created);
  return created;
}

export type { FormPreferences, ProviderPreferences };

export { mergeProviderPreferences };

export interface UseFormPreferencesReturn {
  preferences: FormPreferences;
  isLoading: boolean;
  updatePreferences: (updates: FormPreferenceUpdate) => Promise<FormPreferences>;
}

export function useFormPreferences(): UseFormPreferencesReturn {
  const queryClient = useQueryClient();
  const scope = useContext(FormPreferencesScopeContext);
  const queryKey = scope ? [...FORM_PREFERENCES_QUERY_KEY, scope.key] : FORM_PREFERENCES_QUERY_KEY;
  const backend = scope?.backend ?? createAgentPreferencesService;
  const { data, isPending } = useQuery({
    queryKey,
    queryFn: () => backend.load(),
    staleTime: Infinity,
    gcTime: Infinity,
  });

  const preferences = data ?? DEFAULT_FORM_PREFERENCES;

  const updatePreferences = useCallback(
    async (updates: FormPreferenceUpdate) => {
      const next = await backend.update(updates);
      queryClient.setQueryData<FormPreferences>(queryKey, next);
      return next;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the key is its scope's key
    [backend, queryClient, scope?.key],
  );

  return {
    preferences,
    isLoading: isPending,
    updatePreferences,
  };
}
