import { requireNativeView } from "expo";
import { forwardRef, useCallback, type Ref } from "react";
import type { ViewProps } from "react-native";
import type {
  AlpTerminalInputKeyEvent,
  AlpTerminalInputViewHandle,
  AlpTerminalInputViewProps,
} from "./terminal-input-view";

export type { AlpTerminalInputKeyEvent, AlpTerminalInputViewHandle, AlpTerminalInputViewProps };

interface NativeAlpTerminalInputViewProps extends ViewProps {
  ref?: Ref<AlpTerminalInputViewHandle>;
  onTerminalInput?: (event: { nativeEvent: { data: string } }) => void;
  onTerminalKey?: (event: { nativeEvent: AlpTerminalInputKeyEvent }) => void;
  onFocusChange?: (event: { nativeEvent: { focused: boolean } }) => void;
}

const NativeAlpTerminalInputView = requireNativeView<NativeAlpTerminalInputViewProps>(
  "PaseoTerminal",
  "PaseoTerminalInputView",
);

export const PaseoTerminalInputView = forwardRef<
  AlpTerminalInputViewHandle,
  AlpTerminalInputViewProps
>(function PaseoTerminalInputView(
  { onTerminalInput, onTerminalKey, onFocusChange, ...props },
  ref,
) {
  const handleTerminalInput = useCallback(
    (event: { nativeEvent: { data: string } }) => onTerminalInput?.(event.nativeEvent.data),
    [onTerminalInput],
  );
  const handleTerminalKey = useCallback(
    (event: { nativeEvent: AlpTerminalInputKeyEvent }) => onTerminalKey?.(event.nativeEvent),
    [onTerminalKey],
  );
  const handleFocusChange = useCallback(
    (event: { nativeEvent: { focused: boolean } }) => onFocusChange?.(event.nativeEvent.focused),
    [onFocusChange],
  );

  return (
    <NativeAlpTerminalInputView
      {...props}
      ref={ref}
      onTerminalInput={handleTerminalInput}
      onTerminalKey={handleTerminalKey}
      onFocusChange={handleFocusChange}
    />
  );
});
