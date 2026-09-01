import sunrise1x from "../../assets/p3-new-thread-sunrise.webp";
import sunrise2x from "../../assets/p3-new-thread-sunrise@2x.webp";

interface DraftHeroBackdropProps {
  readonly visible: boolean;
}

const TOP_FADE_MASK =
  "linear-gradient(to bottom, transparent 0%, rgb(0 0 0 / 0.35) 12%, black 30%, black 100%)";
const EDGE_FADE_MASK =
  "linear-gradient(to right, transparent 0%, black 7%, black 93%, transparent 100%)";
const LIGHT_COMPOSER_FIELD =
  "radial-gradient(ellipse 72% 38% at 50% 50%, rgb(255 255 255 / 0.92) 0%, rgb(255 255 255 / 0.92) 42%, rgb(255 255 255 / 0.68) 58%, rgb(255 255 255 / 0.24) 72%, transparent 86%)";
const DARK_COMPOSER_FIELD =
  "radial-gradient(ellipse 76% 42% at 50% 50%, rgb(0 0 0 / 0.85) 0%, rgb(0 0 0 / 0.85) 42%, rgb(0 0 0 / 0.67) 58%, rgb(0 0 0 / 0.3) 74%, transparent 90%)";

export function DraftHeroBackdrop({ visible }: DraftHeroBackdropProps) {
  if (!visible) {
    return null;
  }

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 overflow-hidden bg-white dark:bg-black"
      data-draft-hero-backdrop="true"
    >
      <div
        className="absolute inset-0"
        style={{ maskImage: TOP_FADE_MASK, WebkitMaskImage: TOP_FADE_MASK }}
      >
        <div
          className="absolute inset-0"
          style={{ maskImage: EDGE_FADE_MASK, WebkitMaskImage: EDGE_FADE_MASK }}
        >
          <img
            alt=""
            className="absolute inset-0 size-full object-cover object-bottom opacity-[0.35] dark:opacity-[0.45]"
            data-draft-hero-artwork="true"
            decoding="async"
            draggable={false}
            sizes="100vw"
            src={sunrise1x}
            srcSet={`${sunrise1x} 1920w, ${sunrise2x} 3840w`}
          />
        </div>
      </div>
      <div className="absolute inset-0 dark:hidden" style={{ background: LIGHT_COMPOSER_FIELD }} />
      <div
        className="absolute inset-0 hidden dark:block"
        style={{ background: DARK_COMPOSER_FIELD }}
      />
    </div>
  );
}
