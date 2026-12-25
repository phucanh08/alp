import { createPortal } from "react-dom";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import type { DesktopBrowserCertificateProblem } from "@/desktop/host";
import { getOverlayRoot } from "@/lib/overlay-root";
import { useElementBounds } from "@/lib/use-element-bounds";
import type { BrowserPageProblem } from "./page-problem";

function describeProblem(
  t: TFunction,
  problem: DesktopBrowserCertificateProblem,
  errorCode: string,
): string {
  switch (problem) {
    case "self-signed":
      return t("workspace.browser.certificate.problems.selfSigned");
    case "untrusted-issuer":
      return t("workspace.browser.certificate.problems.untrustedIssuer");
    case "expired":
      return t("workspace.browser.certificate.problems.expired");
    case "not-yet-valid":
      return t("workspace.browser.certificate.problems.notYetValid");
    case "name-mismatch":
      return t("workspace.browser.certificate.problems.nameMismatch");
    case "other":
      return t("workspace.browser.certificate.problems.other", { code: errorCode });
  }
}

/**
 * Covers the guest while a page cannot load because of its certificate, TLS, or a network change. The guest lives in
 * a fixed browser surface below the overlay root, so this portals there like the annotation card.
 */
const NETWORK_CHANGED_DESCRIPTION_KEYS = {
  retried: "workspace.browser.networkChanged.retried",
  "form-not-resent": "workspace.browser.networkChanged.formNotResent",
  unknown: "workspace.browser.networkChanged.description",
  "not-reloaded": "workspace.browser.networkChanged.notReloaded",
} as const;

export function BrowserPageProblemPanel({
  anchor,
  problem,
  continuing,
  onBack,
  onContinue,
  onOpenHttp,
  onRetry,
}: {
  anchor: HTMLElement | null;
  problem: BrowserPageProblem;
  continuing: boolean;
  onBack: () => void;
  onContinue: () => void;
  onOpenHttp: () => void;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  const bounds = useElementBounds(anchor);
  if (!bounds) {
    return null;
  }

  let content;
  if (problem.kind === "network-changed") {
    const description = t(NETWORK_CHANGED_DESCRIPTION_KEYS[problem.reason]);
    // Try again only where a reload can load something: never for a form, or for a reload
    // Chromium already ignored.
    const offersRetry = problem.reason === "retried" || problem.reason === "unknown";
    content = (
      <Alert
        variant="warning"
        title={t("workspace.browser.networkChanged.title", { host: problem.host })}
        description={description}
        testID="browser-page-problem-network-changed"
      >
        <Button variant="outline" onPress={onBack} testID="browser-network-changed-back">
          {t("workspace.browser.networkChanged.back")}
        </Button>
        {offersRetry ? (
          <Button variant="outline" onPress={onRetry} testID="browser-network-changed-retry">
            {t("workspace.browser.networkChanged.retry")}
          </Button>
        ) : null}
      </Alert>
    );
  } else if (problem.kind === "not-tls") {
    content = (
      <Alert
        variant="warning"
        title={t("workspace.browser.certificate.notTls.title", { host: problem.host })}
        description={t("workspace.browser.certificate.notTls.description")}
        testID="browser-page-problem-not-tls"
      >
        <Button variant="outline" onPress={onBack}>
          {t("workspace.browser.certificate.back")}
        </Button>
        <Button variant="outline" onPress={onOpenHttp}>
          {t("workspace.browser.certificate.notTls.openHttp")}
        </Button>
      </Alert>
    );
  } else {
    const warning = problem.warning;
    const canProceed = warning?.canProceed === true;
    content = (
      <Alert
        variant="warning"
        title={t("workspace.browser.certificate.title", { host: problem.host })}
        description={
          <>
            {warning && warning.problems.length > 0 ? (
              <View>
                {warning.problems.map((item) => (
                  <Text key={item} style={styles.problem}>
                    {`• ${describeProblem(t, item, warning.errorCode)}`}
                  </Text>
                ))}
              </View>
            ) : null}
            <Text style={styles.body}>
              {warning && !canProceed
                ? t("workspace.browser.certificate.blockedDescription")
                : t("workspace.browser.certificate.description")}
            </Text>
          </>
        }
        testID="browser-page-problem-certificate"
      >
        <Button variant="outline" onPress={onBack} testID="browser-certificate-back">
          {t("workspace.browser.certificate.back")}
        </Button>
        {canProceed ? (
          <Button
            variant="outline"
            onPress={onContinue}
            disabled={continuing}
            testID="browser-certificate-continue"
          >
            {t("workspace.browser.certificate.continue")}
          </Button>
        ) : null}
      </Alert>
    );
  }

  return createPortal(
    <View style={[styles.overlay, bounds]} pointerEvents="auto" testID="browser-page-problem">
      <View style={styles.frame}>{content}</View>
    </View>,
    getOverlayRoot(),
  );
}

const styles = StyleSheet.create((theme) => ({
  overlay: {
    position: "absolute",
    zIndex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: theme.spacing[6],
    backgroundColor: theme.colors.surface0,
  },
  frame: {
    width: "100%",
    maxWidth: 480,
  },
  problem: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
  },
  body: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
}));
