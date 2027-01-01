export function drawerBottomPadding(restingPadding: number, keyboardTranslation: number) {
  "worklet";
  return Math.max(restingPadding, -keyboardTranslation);
}
