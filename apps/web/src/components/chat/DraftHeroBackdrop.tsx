import sunrise1x from "../../assets/p3-new-thread-sunrise.webp";
import sunrise2x from "../../assets/p3-new-thread-sunrise@2x.webp";

interface DraftHeroBackdropProps {
  readonly visible: boolean;
}

const TOP_FADE_MASK =
  "linear-gradient(to bottom, transparent 0%, rgb(0 0 0 / 0.16) 18%, black 42%, black 100%)";
const EDGE_FADE_MASK =
  "linear-gradient(to right, transparent 0%, black 7%, black 93%, transparent 100%)";
const COMPOSER_IMPACT_MASK =
  "radial-gradient(ellipse 68% 42% at 50% 50%, transparent 0%, transparent 38%, rgb(0 0 0 / 0.14) 55%, rgb(0 0 0 / 0.62) 76%, black 100%)";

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
            className="absolute inset-0 size-full object-cover object-bottom opacity-[0.14] dark:opacity-[0.26]"
            data-draft-hero-artwork="true"
            decoding="async"
            draggable={false}
            sizes="100vw"
            src={sunrise1x}
            srcSet={`${sunrise1x} 1920w, ${sunrise2x} 3840w`}
            style={{
              maskImage: COMPOSER_IMPACT_MASK,
              WebkitMaskImage: COMPOSER_IMPACT_MASK,
            }}
          />
        </div>
      </div>
    </div>
  );
}
