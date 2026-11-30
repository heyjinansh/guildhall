import { useCallback, useEffect, useRef, useState } from 'react';

export interface View {
  x: number;
  y: number;
  k: number;
}

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

const MIN_K = 0.3;
const MAX_K = 3;
const clampK = (k: number) => Math.min(MAX_K, Math.max(MIN_K, k));

/** Zoom by factor `f` about the point (mx, my) in screen space. */
const zoomAbout = (v: View, k: number, mx: number, my: number): View => {
  const f = k / v.k;
  return { k, x: mx - (mx - v.x) * f, y: my - (my - v.y) * f };
};

/** The view that shows all of `b` inside a w×h box, with a margin, never zoomed in past 1. */
export function fitView(b: Bounds, w: number, h: number, pad = 24): View {
  const bw = Math.max(1, b.maxX - b.minX);
  const bh = Math.max(1, b.maxY - b.minY);
  const k = clampK(Math.min(1, (w - pad * 2) / bw, (h - pad * 2) / bh));
  return { k, x: (w - bw * k) / 2 - b.minX * k, y: (h - bh * k) / 2 - b.minY * k };
}

/**
 * Pan and zoom for an SVG whose content sits in a <g transform>: drag (mouse
 * or one finger), wheel, and two-finger pinch. With `fit`, the view starts
 * framed on those bounds, and re-frames when the SVG is resized (e.g. a phone
 * tab becomes visible) until you move it yourself.
 */
export function usePanZoom(initial: View = { x: 0, y: 0, k: 1 }, fit?: Bounds) {
  const [view, setView] = useState(initial);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ dist: number } | null>(null);
  const touched = useRef(false);
  const svg = useRef<SVGSVGElement | null>(null);
  const fitKey = fit ? `${fit.minX},${fit.minY},${fit.maxX},${fit.maxY}` : '';

  useEffect(() => {
    const el = svg.current;
    if (!el || !fit) return;
    touched.current = false;
    const refit = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && !touched.current) setView(fitView(fit, r.width, r.height));
    };
    refit();
    const ro = new ResizeObserver(refit);
    ro.observe(el);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitKey]);

  const onWheel = useCallback((e: React.WheelEvent<SVGSVGElement>) => {
    touched.current = true;
    const rect = e.currentTarget.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    setView((v) => zoomAbout(v, clampK(v.k * Math.exp(-e.deltaY * 0.0015)), mx, my));
  }, []);

  const onPointerDown = useCallback((e: React.PointerEvent<SVGSVGElement>) => {
    if ((e.target as Element).closest('[data-interactive]')) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    e.currentTarget.setPointerCapture(e.pointerId);
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      pinch.current = { dist: Math.hypot(a.x - b.x, a.y - b.y) };
    }
  }, []);

  const onPointerMove = useCallback((e: React.PointerEvent<SVGSVGElement>) => {
    const prev = pointers.current.get(e.pointerId);
    if (!prev) return;
    touched.current = true;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size >= 2 && pinch.current) {
      const [a, b] = [...pointers.current.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const rect = e.currentTarget.getBoundingClientRect();
      const mx = (a.x + b.x) / 2 - rect.left;
      const my = (a.y + b.y) / 2 - rect.top;
      const f = dist / (pinch.current.dist || dist);
      pinch.current = { dist };
      // Half the finger's movement pans too, so the midpoint follows both fingers.
      setView((v) => {
        const z = zoomAbout(v, clampK(v.k * f), mx, my);
        return { ...z, x: z.x + (e.clientX - prev.x) / 2, y: z.y + (e.clientY - prev.y) / 2 };
      });
      return;
    }
    setView((v) => ({ ...v, x: v.x + e.clientX - prev.x, y: v.y + e.clientY - prev.y }));
  }, []);

  const onPointerUp = useCallback((e: React.PointerEvent<SVGSVGElement>) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
  }, []);

  return {
    view,
    setView,
    handlers: { ref: svg, onWheel, onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp, onPointerLeave: onPointerUp },
    transform: `translate(${view.x} ${view.y}) scale(${view.k})`,
  };
}
