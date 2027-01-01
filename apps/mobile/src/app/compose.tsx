import { Redirect } from "expo-router";

export default function ComposeScreen() {
  return (
    <Redirect href={{ pathname: "/(tabs)/posts", params: { view: "drafts", compose: "1" } }} />
  );
}
