/**
 * Camera field of view: the speed kick, and the smoothing that stops it from
 * snapping.
 *
 * The kick itself is wanted — picking up speed should widen the lens, that is
 * half of what makes a wall kick feel fast. What was wrong is that it used to
 * be written straight into the camera every frame: the sprint term already
 * reaches most of its value at 8.6 m/s, and ground acceleration gets there in
 * ~0.14 s, so the whole +2.7° landed inside one or two frames. The eye reads a
 * one-frame change that size as a punch/zoom, not as acceleration.
 *
 * Feeding the target through an exponential approach spreads the same kick over
 * ~0.25 s. The lens now trails the pilot instead of matching them frame for
 * frame, which is also how the slide dip stops popping.
 *
 * Pure functions only; the plugin owns the state.
 */

/** Below this speed the lens is left alone, so a walk never nudges it. */
export const FOV_SPEED_FLOOR = 6;
/** Radians of extra FOV per m/s above the floor. */
export const FOV_SPEED_GAIN = 0.018;
/** Ceiling on the speed kick; 0.1 rad is ~5.7°. */
export const FOV_SPEED_MAX = 0.1;
/** A slide pulls the lens in slightly, which sells the low posture. */
export const FOV_SLIDE_DIP = -0.03;
/**
 * Approach rate, 1/s. 6 reaches 63% of a step in 0.17 s and 95% in 0.5 s: fast
 * enough that the kick still tracks a wall kick, slow enough that a single
 * frame can never carry more than ~10% of it.
 */
export const FOV_APPROACH = 6;
/**
 * Longest step the smoothing will integrate in one frame. A stalled frame
 * (tab switch, shader compile) would otherwise apply the whole delta at once
 * and reintroduce the snap it exists to remove.
 */
const FOV_MAX_STEP = 0.25;

/** Where the lens wants to be for this speed and posture. */
export function targetFov(base: number, speed: number, sliding: boolean): number {
  const over = Math.max(0, speed - FOV_SPEED_FLOOR) * FOV_SPEED_GAIN;
  return base + Math.min(FOV_SPEED_MAX, over) + (sliding ? FOV_SLIDE_DIP : 0);
}

/**
 * One frame of exponential approach toward `target`. Frame-rate independent
 * (splitting a step in two gives the same result as one step of the same total
 * length) and never overshoots.
 */
export function approachFov(current: number, target: number, dt: number): number {
  if (!Number.isFinite(current)) return target;
  if (!Number.isFinite(target)) return current;
  if (!(dt > 0)) return current;
  const step = 1 - Math.exp(-FOV_APPROACH * Math.min(FOV_MAX_STEP, dt));
  return current + (target - current) * step;
}
