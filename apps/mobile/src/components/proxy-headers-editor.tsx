import { useRef, useState } from "react";
import { View, type TextInput } from "react-native";

import { BodyText, Button, IconButton, TextField } from "@/components/ui";
import type { ServerHeader } from "@/lib/server-headers";
import { useNativeTheme } from "@/theme";

export function ProxyHeadersEditor({
  headers,
  onChange,
  disabled = false,
  expanded = false,
}: {
  headers: ServerHeader[];
  onChange: (headers: ServerHeader[]) => void;
  disabled?: boolean;
  /** Always open, for a page that is only about headers. */
  expanded?: boolean;
}) {
  const { spacing } = useNativeTheme().manifest;
  const [open, setOpen] = useState(expanded);
  const [keys, setKeys] = useState(() => headers.map((_, index) => index));
  const nextKey = useRef(headers.length);
  const values = useRef(new Map<number, TextInput>());
  const [focusKey, setFocusKey] = useState<number | null>(null);
  function edit(index: number, field: keyof ServerHeader, value: string) {
    onChange(headers.map((header, i) => (i === index ? { ...header, [field]: value } : header)));
  }
  return (
    <View style={{ gap: spacing.large }}>
      {expanded ? null : (
        <Button
          title={open ? "Hide proxy headers" : "Add proxy headers"}
          intent="quiet"
          accessibilityState={{ expanded: open }}
          disabled={disabled}
          onPress={() => setOpen(!open)}
        />
      )}
      {open ? (
        <>
          <BodyText>
            For a server behind a proxy that asks for a sign-in. Kept securely on this device and
            sent only to your server.
          </BodyText>
          {headers.map((header, index) => (
            <View key={keys[index]} style={{ gap: spacing.small }}>
              <View style={{ alignItems: "center", flexDirection: "row", gap: spacing.extraSmall }}>
                <TextField
                  accessibilityLabel={`Header ${index + 1} name`}
                  placeholder="Header name"
                  autoFocus={focusKey === keys[index]}
                  onFocus={() => setFocusKey(null)}
                  returnKeyType="next"
                  submitBehavior="submit"
                  onSubmitEditing={() => values.current.get(keys[index])?.focus()}
                  value={header.name}
                  onChangeText={(value) => edit(index, "name", value)}
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={!disabled}
                  style={{ flex: 1 }}
                />
                <IconButton
                  label={`Remove header ${index + 1}`}
                  role="delete"
                  disabled={disabled}
                  onPress={() => {
                    setKeys(keys.filter((_, i) => i !== index));
                    onChange(headers.filter((_, i) => i !== index));
                  }}
                />
              </View>
              <TextField
                accessibilityLabel={`Header ${index + 1} value`}
                placeholder="Header value"
                ref={(field) => {
                  if (field) values.current.set(keys[index], field);
                  else values.current.delete(keys[index]);
                }}
                autoComplete="off"
                returnKeyType="done"
                value={header.value}
                onChangeText={(value) => edit(index, "value", value)}
                autoCapitalize="none"
                autoCorrect={false}
                secureTextEntry
                editable={!disabled}
              />
            </View>
          ))}
          <Button
            title="Add header"
            icon="add"
            intent="ordinary"
            disabled={disabled}
            onPress={() => {
              const key = nextKey.current++;
              setKeys([...keys, key]);
              setFocusKey(key);
              onChange([...headers, { name: "", value: "" }]);
            }}
          />
        </>
      ) : null}
    </View>
  );
}
