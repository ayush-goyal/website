"use client";

import { useEffect, useRef } from "react";
import { useTheme } from "next-themes";
import { cn } from "@/lib/utils";
import { buildScene, renderFrame, type Scene } from "./scene";

const PIXEL = 2;
const FPS = 12;

export function PixelLandscape({ className }: { className?: string }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const { resolvedTheme } = useTheme();

  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!wrap || !canvas || !ctx || !resolvedTheme) return;

    const mode = resolvedTheme === "dark" ? "dark" : "light";
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const start = performance.now();
    let scene: Scene | null = null;
    let image: ImageData | null = null;
    let buf: Uint32Array | null = null;
    let raf = 0;
    let last = -Infinity;
    let size = "";

    const draw = (now: number) => {
      if (!scene || !image || !buf) return;
      renderFrame(scene, buf, reduceMotion ? 8 : (now - start) / 1000);
      ctx.putImageData(image, 0, 0);
    };

    const build = () => {
      const { width, height } = wrap.getBoundingClientRect();
      const W = Math.max(1, Math.ceil(width / PIXEL));
      const H = Math.max(1, Math.ceil(height / PIXEL));
      if (`${W}x${H}` === size) return;
      size = `${W}x${H}`;
      canvas.width = W;
      canvas.height = H;
      canvas.style.width = `${W * PIXEL}px`;
      canvas.style.height = `${H * PIXEL}px`;
      scene = buildScene(W, H, mode);
      image = ctx.createImageData(W, H);
      buf = new Uint32Array(image.data.buffer);
      draw(performance.now());
    };

    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      if (now - last < 1000 / FPS) return;
      last = now;
      draw(now);
    };
    const play = () => {
      if (!raf && !reduceMotion) raf = requestAnimationFrame(loop);
    };
    const pause = () => {
      cancelAnimationFrame(raf);
      raf = 0;
    };

    build();
    const resize = new ResizeObserver(build);
    resize.observe(wrap);
    const visibility = new IntersectionObserver(([entry]) =>
      entry.isIntersecting ? play() : pause()
    );
    visibility.observe(wrap);

    return () => {
      pause();
      resize.disconnect();
      visibility.disconnect();
    };
  }, [resolvedTheme]);

  return (
    <div ref={wrapRef} aria-hidden className={cn("pointer-events-none overflow-hidden", className)}>
      <canvas
        ref={canvasRef}
        className="absolute bottom-0 left-0 [image-rendering:pixelated]"
      />
    </div>
  );
}
