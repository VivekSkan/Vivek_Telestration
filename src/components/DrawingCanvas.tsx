import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef } from 'react';
import { useFit } from '../lib/hooks';
import { LOGICAL_H, LOGICAL_W, drawAll, drawLiveSegment, paintPaper } from '../lib/render';
import type { Stroke } from '../lib/types';

export interface CanvasHandle {
  getStrokes(): Stroke[];
  undo(): void;
  clear(): void;
  /** Restart the page clock (used when a blank page restarts the timer). */
  resetClock(): void;
}

interface Props {
  disabled?: boolean;
  onCountChange?: (strokeCount: number) => void;
}

/** The one canvas used for writing, drawing and guessing: black ink, one medium brush. */
export const DrawingCanvas = forwardRef<CanvasHandle, Props>(function DrawingCanvas(
  { disabled, onCountChange },
  handle,
) {
  const { ref: boxRef, size } = useFit(4 / 3);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const strokes = useRef<Stroke[]>([]);
  const current = useRef<Stroke | null>(null);
  const activeId = useRef<number | null>(null);
  const lastPen = useRef(0);
  const clock = useRef(performance.now());

  const ctx = () => canvasRef.current!.getContext('2d')!;
  const notify = useCallback(() => onCountChange?.(strokes.current.length), [onCountChange]);

  const redraw = useCallback(() => {
    if (canvasRef.current) drawAll(ctx(), strokes.current);
  }, []);

  useEffect(() => {
    if (canvasRef.current) paintPaper(ctx());
  }, []);

  useImperativeHandle(handle, () => ({
    getStrokes: () => {
      // End any stroke that is still in progress (for example when the timer expires mid-stroke).
      current.current = null;
      activeId.current = null;
      return strokes.current.map((s) => ({ pts: s.pts.slice() }));
    },
    undo() {
      strokes.current.pop();
      redraw();
      notify();
    },
    clear() {
      strokes.current = [];
      redraw();
      notify();
    },
    resetClock() {
      clock.current = performance.now();
    },
  }));

  const point = (e: { clientX: number; clientY: number }): [number, number, number] => {
    const r = canvasRef.current!.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    const y = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
    return [x, y, Math.round(performance.now() - clock.current)];
  };

  const addPoint = (e: { clientX: number; clientY: number }) => {
    const s = current.current;
    if (!s) return;
    const p = point(e);
    const prev = s.pts[s.pts.length - 1];
    if (prev) {
      const dx = (p[0] - prev[0]) * LOGICAL_W;
      const dy = (p[1] - prev[1]) * LOGICAL_H;
      if (dx * dx + dy * dy < 2.25) return; // ignore sub-1.5px jitter
    }
    s.pts.push(p);
    drawLiveSegment(ctx(), s.pts);
  };

  const down = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (disabled || activeId.current !== null) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    // Palm rejection: ignore touches while a stylus is (or was just) in use.
    if (e.pointerType === 'pen') lastPen.current = performance.now();
    else if (e.pointerType === 'touch' && performance.now() - lastPen.current < 1000) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    activeId.current = e.pointerId;
    current.current = { pts: [point(e)] };
    strokes.current.push(current.current);
    // Draw a dot immediately so taps register.
    const c = ctx();
    const p = current.current.pts[0];
    c.fillStyle = '#111111';
    c.beginPath();
    c.arc(p[0] * LOGICAL_W, p[1] * LOGICAL_H, 4, 0, Math.PI * 2);
    c.fill();
    notify();
  };

  const move = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerType === 'pen') lastPen.current = performance.now();
    if (disabled || activeId.current !== e.pointerId) return;
    const native = e.nativeEvent;
    const events = native.getCoalescedEvents?.() ?? [];
    if (events.length) events.forEach(addPoint);
    else addPoint(e);
  };

  const up = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (activeId.current !== e.pointerId) return;
    activeId.current = null;
    current.current = null;
  };

  return (
    <div ref={boxRef} className="canvas-box">
      <canvas
        ref={canvasRef}
        className="paper"
        width={LOGICAL_W}
        height={LOGICAL_H}
        style={{ width: size.w || undefined, height: size.h || undefined }}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onContextMenu={(e) => e.preventDefault()}
      />
    </div>
  );
});
