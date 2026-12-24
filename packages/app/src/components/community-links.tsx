import { useCallback } from "react";
import { View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { GitHubIcon } from "@/components/icons/github-icon";
import { ALP_REPO_URL } from "@/constants/alp-links";
import { openExternalUrl } from "@/utils/open-external-url";

const renderGitHubIcon = (color: string) => <GitHubIcon color={color} size={14} />;

// Alp has no sponsor page or community server of its own, so only the repository link shows.
export function CommunityLinks() {
  const { t } = useTranslation();
  const handleOpenGitHub = useCallback(() => {
    void openExternalUrl(ALP_REPO_URL);
  }, []);

  return (
    <View style={styles.row}>
      <Button
        variant="ghost"
        leftIcon={renderGitHubIcon}
        onPress={handleOpenGitHub}
        testID="community-links-github-star"
      >
        {t("settings.about.starOnGitHub")}
      </Button>
    </View>
  );
}

const styles = StyleSheet.create(() => ({
  row: {
    flexDirection: "row",
    // Shrinks and wraps rather than running off a narrow phone screen.
    flexShrink: 1,
    flexWrap: "wrap",
    justifyContent: "center",
    alignItems: "center",
    gap: 0,
  },
}));
