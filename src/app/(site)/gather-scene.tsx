"use client";

import { type ReactNode, useEffect, useRef } from "react";

/** As many as public/moss/ holds. */
export const FRAMES = 60;
const LAST = FRAMES - 1;
/** They are empty above and below this part, 1280 wide as well. */
const PART = { top: 120, height: 560 };
/** The last part of the way, in which the last frame stays. */
const REST = 0.15;
/** The `moves` of globals.css, which decides what is shown. This loads for it. */
export const MOVES =
  "(min-width: 1024px) and (prefers-reduced-motion: no-preference) and (scripting: enabled)";

/** First, last, middle, then the gaps, so that a few already tell the story. */
function inOrder() {
  const all = new Set([0, LAST]);
  for (let gap = 32; gap >= 1; gap /= 2)
    for (let i = gap; i < LAST; i += gap) all.add(i);
  return [...all];
}

/** Draws the frame that belongs to the scroll position. Returns how to stop. */
function play(
  scene: HTMLElement,
  stage: HTMLElement,
  canvas: HTMLCanvasElement,
) {
  const brush = canvas.getContext("2d");
  if (!brush) return;
  const moves = matchMedia(MOVES);
  const loaded: Record<string, HTMLImageElement> = {};
  const toLoad = inOrder();
  const left = new AbortController();
  const { signal } = left;
  let near = false;
  let playing = false;
  let asked = 0;

  const draw = () => {
    asked = 0;
    // Hidden, the scene has no height to measure.
    if (!moves.matches) return;
    const all = scene.getBoundingClientRect();
    const held = stage.getBoundingClientRect();
    const way = (held.top - all.top) / (all.height - held.height) / (1 - REST);
    const wanted = Math.round(Math.min(Math.max(way, 0), 1) * LAST);
    const off = (frame: string) => Math.abs(Number(frame) - wanted);
    // The last one says that a person is needed, so it never stands in.
    const [nearest = ""] = Object.keys(loaded)
      .filter((frame) => wanted === LAST || Number(frame) !== LAST)
      .sort((a, b) => off(a) - off(b));
    if (nearest === canvas.dataset.frame) return;
    brush.clearRect(0, 0, canvas.width, canvas.height);
    if (nearest) brush.drawImage(loaded[nearest], 0, -PART.top);
    canvas.dataset.frame = nearest;
  };
  const ask = () => {
    asked ||= requestAnimationFrame(draw);
  };

  const load = () => {
    const frame = toLoad.shift();
    if (frame === undefined) return;
    const image = new Image();
    image.onload = () => {
      if (signal.aborted) return;
      loaded[frame] = image;
      ask();
      load();
    };
    // Without it, the nearest other one is drawn.
    image.onerror = load;
    image.src = `/moss/gather-${String(frame).padStart(2, "0")}.webp`;
  };

  const start = () => {
    if (playing || !near || !moves.matches) return;
    playing = true;
    addEventListener("scroll", ask, { passive: true, signal });
    addEventListener("resize", ask, { signal });
    for (let i = 0; i < 6; i++) load();
  };
  const change = () => {
    start();
    // Back from being hidden, and maybe somewhere else.
    ask();
  };
  moves.addEventListener("change", change, { signal });
  const eye = new IntersectionObserver(
    (seen) => {
      near = seen[seen.length - 1].isIntersecting;
      start();
    },
    { rootMargin: "100% 0px" },
  );
  // In a tall window the scene is near from the start. The page itself is first.
  const paint = new PerformanceObserver(() => eye.observe(scene));
  paint.observe({ type: "paint", buffered: true });

  return () => {
    left.abort();
    toLoad.length = 0;
    cancelAnimationFrame(asked);
    eye.disconnect();
    paint.disconnect();
  };
}

/**
 * What is inside stays in the window while the scene is scrolled past, above
 * the picture. Where nothing moves, it is only what is inside.
 */
export function Scene({ children }: { children: ReactNode }) {
  const scene = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (scene.current && stage.current && canvas.current)
      return play(scene.current, stage.current, canvas.current);
  }, []);
  return (
    <div ref={scene} className="gather moves:h-[calc(var(--tall)+100svh)]">
      <div
        ref={stage}
        className="moves:sticky moves:top-(--edge) moves:flex moves:h-(--tall) moves:flex-col moves:gap-6 moves:pt-12 moves:pb-4"
      >
        {children}
        <canvas
          ref={canvas}
          aria-hidden
          width={1280}
          height={PART.height}
          className="hidden min-h-0 w-(--wide) flex-1 self-center object-contain moves:block"
        />
      </div>
    </div>
  );
}
