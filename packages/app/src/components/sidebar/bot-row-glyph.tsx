import { useMemo } from "react";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { ProjectIconView } from "@/components/project-icon-view";
import type { BotVisual } from "@/bot/bot-presentation";
import { densityIconProps } from "@/styles/density";

const DensityProjectIconView = withUnistyles(ProjectIconView);
const iconBoxProps = densityIconProps("md", () => ({}));

function EmojiGlyph({ glyph, size }: { glyph: string; size: number }) {
  const boxStyle = useMemo(() => [styles.emojiBox, { width: size, height: size }], [size]);
  const textStyle = useMemo(() => ({ fontSize: size - 2, lineHeight: size }), [size]);
  return (
    <View style={boxStyle}>
      <Text style={textStyle}>{glyph}</Text>
    </View>
  );
}

const DensityEmojiGlyph = withUnistyles(EmojiGlyph);

/**
 * The Bot row's leading visual once the user has configured it: their emoji, or a coloured tile
 * with the name's first letter like the project tiles. Sized like a row icon so the label stays
 * on the same rail as the other header rows.
 */
export function BotRowGlyph({
  visual,
  projectViewKey,
}: {
  visual: Exclude<BotVisual, { kind: "default" }>;
  /** Seeds the tile colour, so the same name always gets the same colour. */
  projectViewKey: string;
}) {
  if (visual.kind === "emoji") {
    return <DensityEmojiGlyph glyph={visual.glyph} uniProps={iconBoxProps} />;
  }
  return (
    <DensityProjectIconView
      iconDataUri={null}
      initial={visual.letter}
      projectViewKey={projectViewKey}
      textStyle={styles.letter}
      uniProps={iconBoxProps}
    />
  );
}

const styles = StyleSheet.create({
  emojiBox: { alignItems: "center", justifyContent: "center" },
  letter: { fontSize: 10 },
});
