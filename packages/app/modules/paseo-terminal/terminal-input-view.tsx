import { forwardRef, type Ref } from "react";
import type { ViewProps } from "react-native";

export interface AlpTerminalInputViewHandle {
  focusInput: () => Promise<void>;
  showKeyboard: () => Promise<void>;
  blurInput: () => Promise<void>;
}

export interface AlpTerminalInputKeyEvent {
  key: string;
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
  meta: boolean;
}

export interface AlpTerminalInputViewProps extends ViewProps {
  onTerminalInput?: (data: string) => void;
  onTerminalKey?: (event: AlpTerminalInputKeyEvent) => void;
  onFocusChange?: (focused: boolean) => void;
}

export const PaseoTerminalInputView = forwardRef<
  AlpTerminalInputViewHandle,
  AlpTerminalInputViewProps
>(function PaseoTerminalInputView(
  _props: AlpTerminalInputViewProps,
  _ref: Ref<AlpTerminalInputViewHandle>,
) {
  return null;
});
