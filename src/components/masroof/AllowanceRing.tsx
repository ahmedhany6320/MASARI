import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AccessibilityInfo, Animated, Easing, StyleSheet, View } from 'react-native';

/**
 * The ring around today's مصروف.
 *
 * Drawn as a dial of ticks rather than a stroked arc. There is no SVG library
 * in this project, and adding one would mean a new native binary — the very
 * thing the over-the-air path exists to avoid. A dial needs nothing but
 * rotated Views, and it suits the subject better than a smooth arc would: the
 * day's money goes out in purchases, one notch at a time.
 *
 * Reading it: the dial starts full. As money is spent, the dial opens up
 * clockwise from the top, so what is still lit is what is still his. Once the
 * allowance is gone the dial is empty, and anything beyond it lights again
 * from the top in the firm colour — the same ring, now counting the other way.
 *
 * One animated value drives every tick (`level`: +1 full … 0 empty … −1 a
 * whole allowance over), each tick fading across its own slice of that range,
 * so the native driver animates opacity only and the JS thread is not asked to
 * lay anything out per frame.
 */

const TICKS = 48;

/** Follows the system "reduce motion" setting, live. */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    let alive = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((on) => {
        if (alive) setReduced(on);
      })
      .catch(() => {
        // Not answerable on this platform: keep the calm default animation.
      });
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduced);
    return () => {
      alive = false;
      sub.remove();
    };
  }, []);
  return reduced;
}

export function AllowanceRing({
  size = 252,
  allowance,
  spent,
  color,
  overColor,
  trackColor,
  accessibilityLabel,
  children,
}: {
  size?: number;
  /** The day's figure. */
  allowance: number;
  /** What has gone out of it. May exceed the allowance. */
  spent: number;
  /** The day kind's hue: what is left. */
  color: string;
  /** The firm colour: what went over. */
  overColor: string;
  /** Spent notches. */
  trackColor: string;
  accessibilityLabel: string;
  /** Drawn in the middle of the dial. */
  children?: ReactNode;
}) {
  const reduced = useReducedMotion();

  // +1 … 0 while inside the allowance, 0 … −1 once past it. An allowance of
  // zero (a cycle already spent) is an empty dial, and any spending on it is
  // a full ring of over.
  const level = useMemo(() => {
    const a = Number.isFinite(allowance) ? Math.max(0, allowance) : 0;
    const s = Number.isFinite(spent) ? Math.max(0, spent) : 0;
    if (a <= 0) return s > 0 ? -1 : 0;
    if (s <= a) return 1 - s / a;
    return -Math.min(1, (s - a) / a);
  }, [allowance, spent]);

  const anim = useRef(new Animated.Value(level)).current;

  useEffect(() => {
    if (reduced) {
      anim.stopAnimation();
      anim.setValue(level);
      return;
    }
    const run = Animated.timing(anim, {
      toValue: level,
      duration: 650,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    });
    run.start();
    return () => run.stop();
  }, [anim, level, reduced]);

  // Notch geometry, scaled with the dial so a smaller ring is not a ring of
  // slivers. The pitch at this radius leaves a gap about as wide as a notch.
  const tickW = Math.max(4, Math.round(size * 0.026));
  const tickH = Math.max(12, Math.round(size * 0.085));

  const ticks = useMemo(
    () =>
      Array.from({ length: TICKS }, (_, i) => {
        // Left: lit while `level` is above this notch's slice. The dial opens
        // from the top, so notch 0 is the first to go and the last is the
        // final dirham.
        const left = anim.interpolate({
          inputRange: [(TICKS - 1 - i) / TICKS, (TICKS - i) / TICKS],
          outputRange: [0, 1],
          extrapolate: 'clamp',
        });
        // Over: lit from the top as `level` goes negative.
        const over = anim.interpolate({
          inputRange: [-(i + 1) / TICKS, -i / TICKS],
          outputRange: [1, 0],
          extrapolate: 'clamp',
        });
        return { i, left, over };
      }),
    [anim],
  );

  const pct = Math.round(Math.max(0, level) * 100);

  return (
    <View
      style={{ width: size, height: size }}
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={accessibilityLabel}
      accessibilityValue={{ min: 0, max: 100, now: pct }}
    >
      {ticks.map(({ i, left, over }) => (
        <View
          key={i}
          pointerEvents="none"
          style={[
            styles.spoke,
            {
              left: size / 2 - tickW / 2,
              width: tickW,
              height: size,
              transform: [{ rotate: `${(i * 360) / TICKS}deg` }],
            },
          ]}
        >
          <View style={{ width: tickW, height: tickH, borderRadius: tickW / 2, backgroundColor: trackColor }}>
            <Animated.View
              style={[styles.fill, { borderRadius: tickW / 2, backgroundColor: color, opacity: left }]}
            />
            <Animated.View
              style={[styles.fill, { borderRadius: tickW / 2, backgroundColor: overColor, opacity: over }]}
            />
          </View>
        </View>
      ))}
      <View style={[styles.centre, { padding: tickH + 10 }]}>{children}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  spoke: { position: 'absolute', top: 0, alignItems: 'center' },
  fill: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
  centre: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
