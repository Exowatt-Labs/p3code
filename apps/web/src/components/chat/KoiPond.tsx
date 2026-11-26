import { useEffect, useRef, useSyncExternalStore } from "react";

import { observeResize } from "../../lib/observeResize";
import { createKoiPondRenderer, runKoiPondLoop, type KoiPondRenderer } from "./koiPondRenderer";

function subscribeToRootTheme(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme-id", "class"],
  });
  return () => observer.disconnect();
}

function isKoiThemeShown(): boolean {
  const root = document.documentElement;
  return root.dataset.themeId === "koi" && root.classList.contains("dark");
}

/** The Koi theme's animated pond behind the chat; nothing under any other theme. */
interface KoiPondProps {
  readonly laneLeft: number;
  readonly laneWidth: number;
  /** Where the opaque thread details card starts, if it is open beside the chat. */
  readonly coverLeft: number | null;
}

export function KoiPond(props: KoiPondProps) {
  const shown = useSyncExternalStore(subscribeToRootTheme, isKoiThemeShown, () => false);
  return shown ? <KoiPondCanvas {...props} /> : null;
}

function KoiPondCanvas({ laneLeft, laneWidth, coverLeft }: KoiPondProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pondRef = useRef<{ renderer: KoiPondRenderer; repaint: () => void } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- owns the canvas renderer, its frame loop and a resize observer while mounted
  useEffect(() => {
    const canvas = canvasRef.current;
    const box = canvas?.parentElement;
    if (!canvas || !box) return;
    const renderer = createKoiPondRenderer(canvas);
    const fit = () =>
      renderer.resize(box.clientWidth, box.clientHeight, Math.min(2, window.devicePixelRatio));
    fit();
    const loop = runKoiPondLoop(renderer.draw);
    pondRef.current = { renderer, repaint: loop.repaint };
    const stopObserving = observeResize(box, () => {
      fit();
      loop.repaint();
    });
    return () => {
      stopObserving();
      loop.stop();
      pondRef.current = null;
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the canvas renderer's lane in step with the chat layout
  useEffect(() => {
    const pond = pondRef.current;
    if (!pond) return;
    pond.renderer.setLane(laneLeft, laneWidth, coverLeft ?? Number.POSITIVE_INFINITY);
    pond.repaint();
  }, [laneLeft, laneWidth, coverLeft]);

  return (
    <div data-koi-pond aria-hidden>
      <canvas ref={canvasRef} />
    </div>
  );
}
