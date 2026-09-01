import sunrise1x from "../../assets/p3-new-thread-sunrise.webp";
import sunrise2x from "../../assets/p3-new-thread-sunrise@2x.webp";

interface DraftHeroBackdropProps {
  readonly visible: boolean;
}

const LIGHT_COMPOSER_FIELD =
  "radial-gradient(ellipse 72% 38% at 50% 50%, rgb(255 255 255 / 0.8) 0%, rgb(255 255 255 / 0.8) 42%, rgb(255 255 255 / 0.55) 58%, rgb(255 255 255 / 0.18) 72%, transparent 86%)";
const DARK_COMPOSER_FIELD =
  "radial-gradient(ellipse 76% 42% at 50% 50%, rgb(0 0 0 / 0.7) 0%, rgb(0 0 0 / 0.7) 42%, rgb(0 0 0 / 0.5) 58%, rgb(0 0 0 / 0.22) 74%, transparent 90%)";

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
      <img
        alt=""
        className="absolute inset-0 size-full object-cover object-bottom opacity-[0.22] dark:opacity-[0.3]"
        data-draft-hero-artwork="true"
        decoding="async"
        draggable={false}
        sizes="100vw"
        src={sunrise1x}
        srcSet={`${sunrise1x} 1920w, ${sunrise2x} 3840w`}
      />
      <div className="absolute inset-0 dark:hidden" style={{ background: LIGHT_COMPOSER_FIELD }} />
      <div
        className="absolute inset-0 hidden dark:block"
        style={{ background: DARK_COMPOSER_FIELD }}
      />
    </div>
  );
}
