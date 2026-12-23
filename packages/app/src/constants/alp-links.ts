/**
 * Links to the Alp repository and its user docs. Every help link the app shows points here.
 *
 * Docs are the Markdown files in `public-docs/` rendered by GitHub, so anchors are GitHub's
 * heading slugs: a heading written as `## Metadata generation {#metadata-generation}` keeps the
 * `{#id}` text on GitHub and slugs to `metadata-generation-metadata-generation`.
 * `alp-links.test.ts` checks that every file and anchor exists in the repo.
 *
 * Paseo URLs that must stay (pairing links on app.paseo.sh, the relay, the plugin registry and
 * Paseo's public plugin catalog) are listed in docs/fork-identity.md and do not belong here.
 */
export const ALP_REPO_URL = "https://github.com/phucanh08/alp";

const ALP_DOCS_BASE_URL = `${ALP_REPO_URL}/blob/main/public-docs`;

function alpDocsUrl(file: string, anchor?: string): string {
  return anchor ? `${ALP_DOCS_BASE_URL}/${file}#${anchor}` : `${ALP_DOCS_BASE_URL}/${file}`;
}

export const ALP_DOCS = {
  home: alpDocsUrl("index.md"),
  setup: alpDocsUrl("installation.md"),
  updates: alpDocsUrl("installation.md", "updates-and-release-channels"),
  cli: alpDocsUrl("cli.md"),
  skills: alpDocsUrl("skills.md"),
  worktrees: alpDocsUrl("worktrees.md"),
  configuration: alpDocsUrl("configuration.md"),
  metadataGeneration: alpDocsUrl("configuration.md", "metadata-generation-metadata-generation"),
  remoteAccess: alpDocsUrl("server/remote-access.md"),
  tailscale: alpDocsUrl("server/remote-access.md", "tailscale"),
  relaySecurity: alpDocsUrl("security/relay-encryption.md"),
  pluginSources: alpDocsUrl("reference/plugins.md", "plugin-sources"),
} as const;
