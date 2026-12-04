import type { ProviderAlpToolsPolicy } from "@alp/protocol/provider-config";

interface ProviderAlpToolSettings {
  paseoTools?: ProviderAlpToolsPolicy;
}

export function resolveAlpToolPolicy(
  providerId: string,
  providerSettings: Readonly<Record<string, ProviderAlpToolSettings>> | undefined,
): ProviderAlpToolsPolicy | undefined {
  return providerSettings?.[providerId]?.paseoTools;
}

export function isAlpToolEnabled(
  policy: ProviderAlpToolsPolicy | undefined,
  toolName: string,
): boolean {
  if (toolName === "speak") {
    return true;
  }
  if (!isAlpToolPolicyEnabled(policy)) {
    return false;
  }
  return !policy?.disabledTools?.includes(toolName);
}

export function isAlpToolPolicyEnabled(policy: ProviderAlpToolsPolicy | undefined): boolean {
  return policy?.enabled !== false;
}
