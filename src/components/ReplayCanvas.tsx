import { useEffect, useMemo, useRef } from 'react';
import { useFit } from '../lib/hooks';
import { LOGICAL_H, LOGICAL_W, drawAll } from '../lib/render';
import { buildTimeline } from '../lib/timeline';
import type { Stroke } from '../lib/types';

interface Props {
  strokes: Stroke[];
  speed: number;
  /** Change to restart the animation from the beginning. */
  runKey: number;
  /** Change to jump straight to the finished page. */
  skipKey: number;
  onDone: () => void;
}

/** Replays recorded strokes with the same renderer used for drawing. */
export function ReplayCanvas({ strokes, speed, runKey, skipKey, onDone }: Props) {
  const { ref: boxRef, size } = useFit(4 / 3);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const timeline = useMemo(() => buildTimeline(strokes), [strokes]);
  const done = useRef(onDone);
  done.current = onDone;
  const raf = useRef(0);
  const finished = useRef(false);

  const paintFinal = () => {
    if (canvasRef.current) drawAll(canvasRef.current.getContext('2d')!, timeline.strokes);
  };

  useEffect(() => {
    finished.current = false;
    const c = canvasRef.current;
    if (!c) return;
    const ctx = c.getContext('2d')!;
    const start = performance.now();
    const tick = () => {
      const cursor = (performance.now() - start) * speed;
      drawAll(ctx, timeline.strokes, cursor);
      if (cursor >= timeline.duration) {
        finished.current = true;
        done.current();
        return;
      }
      raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf.current);
  }, [timeline, speed, runKey]);

  useEffect(() => {
    if (skipKey === 0) return;
    cancelAnimationFrame(raf.current);
    paintFinal();
    if (!finished.current) {
      finished.current = true;
      done.current();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [skipKey]);

  return (
    <div ref={boxRef} className="canvas-box">
      <canvas
        ref={canvasRef}
        className="paper"
        width={LOGICAL_W}
        height={LOGICAL_H}
        style={{ width: size.w || undefined, height: size.h || undefined }}
      />
    </div>
  );
}
