import type { Stroke } from './types';

export const LOGICAL_W = 1200;
export const LOGICAL_H = 900;
export const LINE_WIDTH = 8; // one medium brush
export const INK = '#111111';

export function paintPaper(ctx: CanvasRenderingContext2D) {
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, LOGICAL_W, LOGICAL_H);
}

function setup(ctx: CanvasRenderingContext2D) {
  ctx.lineWidth = LINE_WIDTH;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = INK;
  ctx.fillStyle = INK;
}

/** Draws one stroke, optionally only up to `cursorMs` on its own timeline. */
export function drawStroke(ctx: CanvasRenderingContext2D, stroke: Stroke, cursorMs = Infinity) {
  const pts = cursorMs === Infinity ? stroke.pts : stroke.pts.filter((p) => p[2] <= cursorMs);
  if (pts.length === 0) return;
  setup(ctx);
  const X = (p: number[]) => p[0] * LOGICAL_W;
  const Y = (p: number[]) => p[1] * LOGICAL_H;
  if (pts.length === 1) {
    ctx.beginPath();
    ctx.arc(X(pts[0]), Y(pts[0]), LINE_WIDTH / 2, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  ctx.beginPath();
  ctx.moveTo(X(pts[0]), Y(pts[0]));
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (X(pts[i]) + X(pts[i + 1])) / 2;
    const my = (Y(pts[i]) + Y(pts[i + 1])) / 2;
    ctx.quadraticCurveTo(X(pts[i]), Y(pts[i]), mx, my);
  }
  const last = pts[pts.length - 1];
  ctx.lineTo(X(last), Y(last));
  ctx.stroke();
}

export function drawAll(ctx: CanvasRenderingContext2D, strokes: Stroke[], cursorMs = Infinity) {
  paintPaper(ctx);
  for (const s of strokes) {
    if (s.pts[0] && s.pts[0][2] > cursorMs) break;
    drawStroke(ctx, s, cursorMs);
  }
}

/** Incremental segment used while a stroke is being drawn. */
export function drawLiveSegment(ctx: CanvasRenderingContext2D, pts: Stroke['pts']) {
  const n = pts.length;
  if (n < 2) return;
  setup(ctx);
  const X = (i: number) => pts[i][0] * LOGICAL_W;
  const Y = (i: number) => pts[i][1] * LOGICAL_H;
  ctx.beginPath();
  if (n === 2) {
    ctx.moveTo(X(0), Y(0));
    ctx.lineTo((X(0) + X(1)) / 2, (Y(0) + Y(1)) / 2);
  } else {
    ctx.moveTo((X(n - 3) + X(n - 2)) / 2, (Y(n - 3) + Y(n - 2)) / 2);
    ctx.quadraticCurveTo(X(n - 2), Y(n - 2), (X(n - 2) + X(n - 1)) / 2, (Y(n - 2) + Y(n - 1)) / 2);
  }
  ctx.stroke();
}

export function strokesToBlob(strokes: Stroke[]): Promise<Blob> {
  const c = document.createElement('canvas');
  c.width = LOGICAL_W;
  c.height = LOGICAL_H;
  const ctx = c.getContext('2d')!;
  drawAll(ctx, strokes);
  return new Promise((resolve, reject) =>
    c.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not save image'))), 'image/png'),
  );
}
