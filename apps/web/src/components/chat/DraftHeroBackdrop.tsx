import cloudsL from "../../assets/p3-new-thread-clouds-l.svg";

interface DraftHeroBackdropProps {
  readonly visible: boolean;
}

export function DraftHeroBackdrop({ visible }: DraftHeroBackdropProps) {
  if (!visible) {
    return null;
  }

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 z-10 overflow-hidden bg-white dark:bg-black"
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
    </div>
  );
}
