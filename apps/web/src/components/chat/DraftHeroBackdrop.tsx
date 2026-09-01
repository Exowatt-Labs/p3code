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
      className="pointer-events-none absolute inset-0 overflow-hidden bg-white dark:bg-black"
      data-draft-hero-backdrop="true"
    >
      <div
        className="absolute inset-0 dark:hidden"
        style={{
          background:
            "radial-gradient(ellipse at 50% 82%, rgb(251 146 60 / 0.16) 0%, rgb(244 63 94 / 0.065) 30%, transparent 67%)",
        }}
      />
      <div
        className="absolute inset-0 hidden dark:block"
        style={{
          background:
            "radial-gradient(ellipse at 50% 82%, rgb(249 115 22 / 0.13) 0%, rgb(225 29 72 / 0.055) 32%, transparent 66%)",
        }}
      />

      <div
        className="absolute -left-[12%] top-[8%] h-[34%] w-[62%] rounded-[50%] opacity-45 blur-3xl dark:opacity-25"
        style={{
          background:
            "radial-gradient(ellipse, rgb(148 163 184 / 0.16) 0%, rgb(203 213 225 / 0.075) 44%, transparent 72%)",
        }}
      />
      <div
        className="absolute -right-[15%] top-[18%] h-[38%] w-[66%] rounded-[50%] opacity-40 blur-3xl dark:opacity-20"
        style={{
          background:
            "radial-gradient(ellipse, rgb(148 163 184 / 0.14) 0%, rgb(226 232 240 / 0.06) 45%, transparent 74%)",
        }}
      />

      <svg
        className="absolute inset-x-0 bottom-0 h-[82%] w-full opacity-55 dark:opacity-65"
        preserveAspectRatio="xMidYMax slice"
        viewBox="0 0 1200 800"
      >
        <defs>
          <linearGradient id="p3-draft-arc-warm" x1="0%" x2="100%" y1="0%" y2="0%">
            <stop offset="0%" stopColor="#fb923c" stopOpacity="0" />
            <stop offset="28%" stopColor="#fb923c" stopOpacity="0.44" />
            <stop offset="51%" stopColor="#f43f5e" stopOpacity="0.5" />
            <stop offset="72%" stopColor="#ec4899" stopOpacity="0.3" />
            <stop offset="100%" stopColor="#ec4899" stopOpacity="0" />
          </linearGradient>
          <linearGradient id="p3-draft-arc-neutral" x1="0%" x2="100%" y1="0%" y2="0%">
            <stop offset="0%" stopColor="currentColor" stopOpacity="0" />
            <stop offset="50%" stopColor="currentColor" stopOpacity="0.19" />
            <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
          </linearGradient>
        </defs>
        <g className="text-zinc-500 dark:text-zinc-400" fill="none">
          <path
            d="M-140 770C135 215 1065 215 1340 770"
            stroke="url(#p3-draft-arc-neutral)"
            strokeWidth="1.25"
          />
          <path
            d="M-30 800C205 330 995 330 1230 800"
            stroke="url(#p3-draft-arc-warm)"
            strokeWidth="1.5"
          />
          <path
            d="M145 820C330 460 870 460 1055 820"
            stroke="url(#p3-draft-arc-warm)"
            strokeWidth="1"
          />
          <path
            d="M300 820C420 575 780 575 900 820"
            stroke="url(#p3-draft-arc-neutral)"
            strokeWidth="0.8"
          />
        </g>
      </svg>

      <div
        className="absolute left-1/2 top-1/2 h-[26rem] w-[min(92vw,58rem)] -translate-x-1/2 -translate-y-1/2 rounded-[50%] dark:hidden"
        style={{
          background:
            "radial-gradient(ellipse, rgb(255 255 255 / 0.96) 0%, rgb(255 255 255 / 0.84) 38%, transparent 74%)",
        }}
      />
      <div
        className="absolute left-1/2 top-1/2 hidden h-[26rem] w-[min(92vw,58rem)] -translate-x-1/2 -translate-y-1/2 rounded-[50%] dark:block"
        style={{
          background:
            "radial-gradient(ellipse, rgb(0 0 0 / 0.96) 0%, rgb(0 0 0 / 0.86) 38%, transparent 74%)",
        }}
      />
    </div>
  );
}
