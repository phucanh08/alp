export interface NativeLaunchPrompts {
  prompts: string[];
  /** Prefixes of plugin prompts that the native prompts replace. */
  supersedes: readonly string[];
}

/** Plugin prompts first, minus the ones the native prompts supersede, then the native ones. */
export function mergeLaunchPrompts(
  pluginPrompts: readonly string[] | undefined,
  native: NativeLaunchPrompts,
): string[] {
  return [
    ...(pluginPrompts ?? []).filter(
      (prompt) => !native.supersedes.some((prefix) => prompt.startsWith(prefix)),
    ),
    ...native.prompts,
  ];
}
