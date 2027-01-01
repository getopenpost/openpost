import { useRef, useState } from "react";
import { View, type TextInput } from "react-native";
import { BodyText, Button, TextField } from "./ui";
import type { ServerHeader } from "@/lib/server-headers";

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
  const [open, setOpen] = useState(expanded);
  const [keys, setKeys] = useState(() => headers.map((_, index) => index));
  const nextKey = useRef(headers.length);
  const values = useRef(new Map<number, TextInput>());
  const [focusKey, setFocusKey] = useState<number | null>(null);
  function edit(index: number, field: keyof ServerHeader, value: string) {
    onChange(headers.map((header, i) => (i === index ? { ...header, [field]: value } : header)));
  }
  return (
    <View style={{ gap: 12 }}>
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
            For servers behind an authenticating proxy. Headers are stored securely on this device
            and sent only to your server.
          </BodyText>
          {headers.map((header, index) => (
            <View key={keys[index]} style={{ gap: 8 }}>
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
              />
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
              <Button
                title={`Remove header ${index + 1}`}
                intent="quiet"
                disabled={disabled}
                onPress={() => {
                  setKeys(keys.filter((_, i) => i !== index));
                  onChange(headers.filter((_, i) => i !== index));
                }}
              />
            </View>
          ))}
          <Button
            title="Add header"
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
