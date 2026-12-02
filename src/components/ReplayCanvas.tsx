import { useEffect, useMemo, useRef } from 'react';
import { useFit } from '../lib/hooks';
import { LOGICAL_H, LOGICAL_W, drawAll } from '../lib/render';
import { buildTimeline } from '../lib/timeline';
import type { Stroke } from '../lib/types';

interface Props {
  strokes: Stroke[];
  speed: number;
  paused: boolean;
  /** Change to restart the animation from the beginning. */
  runKey: number;
  /** Increment to jump straight to the finished page. */
  skipKey: number;
  onDone: () => void;
}

/** Replays recorded strokes with the same renderer used for drawing. Pausing freezes the animation in place. */
export function ReplayCanvas({ strokes, speed, paused, runKey, skipKey, onDone }: Props) {
  const { ref: boxRef, size } = useFit(4 / 3);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const timeline = useMemo(() => buildTimeline(strokes), [strokes]);
  const done = useRef(onDone);
  done.current = onDone;
  const raf = useRef(0);
  const finished = useRef(false);
  const elapsed = useRef(0); // animation time in ms, preserved across pause/resume and speed changes
  const lastSkip = useRef(skipKey);

  const ctx = () => canvasRef.current!.getContext('2d')!;

  // Reset to the first frame whenever the page changes or a replay is requested.
  useEffect(() => {
    elapsed.current = 0;
    finished.current = false;
    drawAll(ctx(), timeline.strokes, 0);
  }, [timeline, runKey]);

  // Advance the animation while not paused.
  useEffect(() => {
    if (paused || finished.current) return;
    let last = performance.now();
    const tick = () => {
      const now = performance.now();
      elapsed.current += Math.max(0, now - last) * speed;
      last = now;
      drawAll(ctx(), timeline.strokes, elapsed.current);
      if (elapsed.current >= timeline.duration) {
        finished.current = true;
        done.current();
        return;
      }
      raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf.current);
  }, [timeline, speed, runKey, paused]);

  // Skip: show the finished page immediately.
  useEffect(() => {
    if (skipKey === lastSkip.current) return;
    lastSkip.current = skipKey;
    cancelAnimationFrame(raf.current);
    elapsed.current = timeline.duration;
    drawAll(ctx(), timeline.strokes);
    if (!finished.current) {
      finished.current = true;
      done.current();
    }
  }, [skipKey, timeline]);

  return (
    <div ref={boxRef} className="canvas-box">
      <canvas
        ref={canvasRef}
        className="paper"
        width={LOGICAL_W}
        height={LOGICAL_H}
        style={{ width: size.w || 1, height: size.h || 1 }}
      />
    </div>
  );
}
