// Copied from t3code (apps/web/src/components/settings/SecretInput.tsx), Copyright (c) 2026 T3 Tools Inc., MIT License.
// See src/shared/hyper-voice/NOTICE.md.
// Adapted for HyperTask by NaveDanan: only the controlled form the voice key dialog uses (no DraftInput commit mode).
import { useTr } from '@/i18n';
import { Input, type InputProps } from "../ui/input";

type SecretInputProps = Omit<InputProps, "type" | "autoComplete" | "defaultValue" | "value"> & {
  /** Pass only the replacement draft as `value`. */
  readonly configured?: boolean;
  readonly value: string;
};

export function SecretInput({ configured = false, placeholder, ...props }: SecretInputProps) {
  const { tr } = useTr();
  return (
    <Input
      {...props}
      type="password"
      autoComplete="off"
      spellCheck={false}
      placeholder={
        configured ? tr('hyperVoice.secretInput.storedSecret') : (placeholder ?? tr('hyperVoice.secretInput.notSet'))
      }
    />
  );
}
