import { ProtectedIcon } from "@/components/protected-icon";
import { ThemeIcon } from "@/components/theme-icon";
import { NATIVE_ICON_ROLES, type NativeIconRole, type NativeProtectedIconRole } from "@/theme";

export type IconRole = NativeIconRole | NativeProtectedIconRole;

function isThemeRole(role: IconRole): role is NativeIconRole {
  return (NATIVE_ICON_ROLES as readonly string[]).includes(role);
}

/** Draws a role from the theme's icon pack, or from the fixed media and status set. */
export function RoleIcon({
  role,
  size,
  tintColor,
}: {
  role: IconRole;
  size: number;
  tintColor: string;
}) {
  return isThemeRole(role) ? (
    <ThemeIcon role={role} size={size} tintColor={tintColor} />
  ) : (
    <ProtectedIcon role={role} size={size} tintColor={tintColor} />
  );
}
