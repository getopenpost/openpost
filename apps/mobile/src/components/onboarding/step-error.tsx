import { BodyText } from "@/components/ui";
import { useNativeTheme } from "@/theme";

/** What went wrong, right above the button that tries again. */
export function StepError({ message }: { message: string | null | undefined }) {
  const { colors } = useNativeTheme().manifest;
  if (!message) return null;
  return (
    <BodyText
      accessibilityLiveRegion="polite"
      accessibilityRole="alert"
      style={{ color: colors.error }}
    >
      {message}
    </BodyText>
  );
}
