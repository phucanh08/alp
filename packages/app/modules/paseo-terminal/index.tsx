import { requireNativeView } from "expo";
import { useCallback, useMemo } from "react";
import type { StyleProp, ViewStyle } from "react-native";

import type { AlpTerminalCellMetrics, AlpTerminalFrame, AlpTerminalTheme } from "./contract";
import { encodeTerminalCustomGlyphs, type AlpTerminalCustomGlyph } from "./custom-glyphs";
import { encodeTerminalFrame, type NativeAlpTerminalFrame } from "./frame-encoding";

export * from "./contract";

export interface AlpTerminalViewProps {
  frame: AlpTerminalFrame;
  theme: AlpTerminalTheme;
  fontFamily: string;
  /** Font size in points after the system font scale is applied. */
  fontSize: number;
  onCellMetrics?: (metrics: AlpTerminalCellMetrics) => void;
  style?: StyleProp<ViewStyle>;
}

interface NativeAlpTerminalViewProps extends Omit<AlpTerminalViewProps, "frame" | "onCellMetrics"> {
  frame: NativeAlpTerminalFrame;
  customGlyphs: AlpTerminalCustomGlyph[];
  onCellMetrics?: (event: { nativeEvent: AlpTerminalCellMetrics }) => void;
}

const NativeAlpTerminalView = requireNativeView<NativeAlpTerminalViewProps>("PaseoTerminal");
const CUSTOM_GLYPHS = encodeTerminalCustomGlyphs();

export function PaseoTerminalView({ frame, onCellMetrics, ...props }: AlpTerminalViewProps) {
  const nativeFrame = useMemo(() => encodeTerminalFrame(frame), [frame]);
  const handleCellMetrics = useCallback(
    (event: { nativeEvent: AlpTerminalCellMetrics }) => onCellMetrics?.(event.nativeEvent),
    [onCellMetrics],
  );
  return (
    <NativeAlpTerminalView
      {...props}
      frame={nativeFrame}
      customGlyphs={CUSTOM_GLYPHS}
      onCellMetrics={handleCellMetrics}
    />
  );
}
