import cloudsL from "../../assets/p3-new-thread-clouds-l.png";

interface DraftHeroBackdropProps {
  readonly visible: boolean;
}

const NARROW_LIGHT_COMPOSER_FIELD =
  "radial-gradient(ellipse 66% 28% at 50% 48%, rgb(255 255 255 / 0.88) 0%, rgb(255 255 255 / 0.88) 42%, rgb(255 255 255 / 0.55) 60%, transparent 78%)";
const NARROW_DARK_COMPOSER_FIELD =
  "radial-gradient(ellipse 66% 28% at 50% 48%, rgb(0 0 0 / 0.82) 0%, rgb(0 0 0 / 0.82) 42%, rgb(0 0 0 / 0.5) 60%, transparent 78%)";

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
        className="absolute inset-0 size-full object-cover object-right-bottom opacity-[0.72] dark:opacity-[0.78]"
        data-draft-hero-artwork="true"
        decoding="async"
        draggable={false}
        sizes="100vw"
        src={cloudsL}
      />
      <div
        className="absolute inset-0 lg:hidden dark:hidden"
        style={{ background: NARROW_LIGHT_COMPOSER_FIELD }}
      />
      <div
        className="absolute inset-0 hidden dark:block lg:dark:hidden"
        style={{ background: NARROW_DARK_COMPOSER_FIELD }}
      />
    </div>
  );
}
