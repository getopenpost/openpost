import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Animated, Easing, Pressable, StyleSheet, View, type PressableProps } from "react-native";
import { SvgXml } from "react-native-svg";
import { DITHER_BUTTON_OPACITY, gradientSvg } from "@openpost/dither/paint";
import { useReduceMotion } from "./use-reduce-motion";

const INTERACTION_STEPS = 16;
const PRESS_INTENSITY = 1.5;
const TRANSITION_MS = 160;

// Buttons of one height and ink share their drawn steps, so a screen full of
// them draws each pattern once.
const drawnFrames = new Map<string, string>();
const MAX_DRAWN_FRAMES = 256;

function textureFrame(height: number, ink: string, step: number): string {
  const key = `${height}:${ink}:${step}`;
  const drawn = drawnFrames.get(key);
  if (drawn !== undefined) return drawn;
  const pattern = gradientSvg({
    length: height,
    kind: "button",
    direction: "up",
    intensity: (step / INTERACTION_STEPS) * PRESS_INTENSITY,
    ink,
  });
  const frame = `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="${height}"><defs><pattern id="dither" width="8" height="${height}" patternUnits="userSpaceOnUse">${pattern}</pattern></defs><rect width="100%" height="${height}" fill="url(#dither)"/></svg>`;
  if (drawnFrames.size >= MAX_DRAWN_FRAMES) drawnFrames.clear();
  drawnFrames.set(key, frame);
  return frame;
}

/** Native input drives the shared Bayer material, without frames running at rest. */
export function DitherPressable({
  children,
  radius,
  textureInk,
  textureAtRest = true,
  textureOpacity = DITHER_BUTTON_OPACITY,
  focusColor,
  ...props
}: Omit<PressableProps, "ref"> & {
  radius: number;
  textureInk?: string;
  /** Turn off for ordinary actions, which show the texture only while pressed, hovered or focused. */
  textureAtRest?: boolean;
  textureOpacity?: number;
  focusColor: string;
}) {
  const reducedMotion = useReduceMotion();
  const [progress] = useState(() => new Animated.Value(0));
  const [step, setStep] = useState(0);
  const [height, setHeight] = useState(0);
  const [focused, setFocused] = useState(false);
  const ink = textureInk;
  const opacity = textureOpacity;
  const box = useRef<View>(null);
  // Measured before the first paint, so the texture appears together with its button.
  useLayoutEffect(() => {
    const measured = box.current?.getBoundingClientRect?.().height;
    if (measured) setHeight(Math.ceil(measured));
  }, []);
  const interaction = useRef({ hovered: false, focused: false, pressed: false });
  useEffect(() => {
    if (!ink) return;
    const subscription = progress.addListener(({ value }) =>
      setStep(Math.round((value * INTERACTION_STEPS) / PRESS_INTENSITY)),
    );
    progress.setValue(0);
    return () => {
      progress.stopAnimation();
      progress.removeListener(subscription);
    };
  }, [progress, ink]);

  function settle() {
    // Untextured rows have nothing to redraw between states.
    if (!ink) return;
    const { hovered, focused, pressed } = interaction.current;
    const target = props.disabled ? 0 : pressed ? PRESS_INTENSITY : hovered || focused ? 1 : 0;
    progress.stopAnimation();
    if (reducedMotion) progress.setValue(target);
    else
      Animated.timing(progress, {
        toValue: target,
        duration: TRANSITION_MS,
        easing: Easing.out(Easing.exp),
        useNativeDriver: false,
      }).start();
  }

  useEffect(() => {
    if (props.disabled) {
      interaction.current.pressed = false;
      progress.stopAnimation();
      progress.setValue(0);
    }
  }, [props.disabled, progress]);

  return (
    <Pressable
      {...props}
      ref={box}
      onLayout={(event) => {
        setHeight(Math.ceil(event.nativeEvent.layout.height));
        props.onLayout?.(event);
      }}
      onHoverIn={(event) => {
        interaction.current.hovered = true;
        settle();
        props.onHoverIn?.(event);
      }}
      onHoverOut={(event) => {
        interaction.current.hovered = false;
        settle();
        props.onHoverOut?.(event);
      }}
      onFocus={(event) => {
        setFocused(true);
        interaction.current.focused = true;
        settle();
        props.onFocus?.(event);
      }}
      onBlur={(event) => {
        setFocused(false);
        interaction.current.focused = false;
        settle();
        props.onBlur?.(event);
      }}
      onPressIn={(event) => {
        interaction.current.pressed = true;
        settle();
        props.onPressIn?.(event);
      }}
      onPressOut={(event) => {
        interaction.current.pressed = false;
        settle();
        props.onPressOut?.(event);
      }}
    >
      {(state) => (
        <>
          {!props.disabled && ink && height && (textureAtRest || step > 0) ? (
            <View
              accessible={false}
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              pointerEvents="none"
              style={[
                StyleSheet.absoluteFill,
                { borderRadius: radius, overflow: "hidden", opacity },
              ]}
            >
              <SvgXml xml={textureFrame(height, ink, step)} width="100%" height={height} />
            </View>
          ) : null}
          {focused ? (
            <View
              pointerEvents="none"
              style={[
                StyleSheet.absoluteFill,
                { borderRadius: radius, borderColor: focusColor, borderWidth: 2 },
              ]}
            />
          ) : null}
          {typeof children === "function" ? children(state) : children}
        </>
      )}
    </Pressable>
  );
}
