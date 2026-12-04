import { useEffect, useState } from "react";

/**
 * The value, held back until it has stopped changing for `delayMilliseconds`.
 *
 * Extracted from the create page, where it exists for one reason: every screen
 * that renders a live preview rebuilds a WebGL scene when its inputs change,
 * and a burst of keystrokes would tear down and recreate the GL context on
 * every character. The account page's backdrop is the second such screen, and
 * a second copy of four lines is how two previews come to debounce by
 * different amounts for no stated reason.
 */
export function useDebouncedValue<ValueType>(value: ValueType, delayMilliseconds: number): ValueType {
  const [debouncedValue, setDebouncedValue] = useState(value);
  useEffect(() => {
    const timeoutId = setTimeout(() => setDebouncedValue(value), delayMilliseconds);
    return () => clearTimeout(timeoutId);
  }, [value, delayMilliseconds]);
  return debouncedValue;
}

/**
 * How long a live preview waits before rebuilding its scene.
 *
 * Long enough that typing a word rebuilds once rather than per character,
 * short enough that a chip toggle still feels immediate.
 */
export const PREVIEW_REBUILD_DEBOUNCE_MILLISECONDS = 300;

/**
 * The value, frozen at whatever it last was while `isHeld` is true.
 *
 * The second half of the same concern the debounce above exists for — WHEN a
 * live preview is allowed to rebuild its scene — and it lives beside it so that
 * the two cannot be tuned against each other from different files.
 *
 * Debouncing answers "has the visitor stopped changing this"; this answers
 * "is the canvas allowed to be rebuilt at all right now". The create page needs
 * both, and needed the second one badly enough to be worth a hook: a world
 * change reset the world style in the same click that started the departure
 * animation, the style is part of the preview's seed, and 300 ms later the
 * debounce landed and REBUILT THE WORLD BEING LEFT — a full canvas teardown, a
 * new GPU device, every texture re-uploaded, for a scene already halfway off
 * the screen. Measured on a production build: two canvas mounts per world
 * change, every time, on every family.
 *
 * Returning the live value whenever nothing is held keeps the ordinary path
 * exactly as cheap as it was — no extra render, no copy — and means a hold that
 * is never asked for costs one boolean.
 */
export function useValueHeldWhile<ValueType>(value: ValueType, isHeld: boolean): ValueType {
  // Tracks `value` through every render in which nothing is held, so the
  // instant a hold begins this already holds the last released value. An effect
  // rather than a ref written during render: a render React throws away must
  // not be able to decide what the next hold freezes.
  const [lastReleasedValue, setLastReleasedValue] = useState(value);
  useEffect(() => {
    if (isHeld) {
      return;
    }
    setLastReleasedValue(value);
  }, [isHeld, value]);
  return isHeld ? lastReleasedValue : value;
}
