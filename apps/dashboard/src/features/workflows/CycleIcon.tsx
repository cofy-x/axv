const drawings = {
  work: (
    <>
      <path d="M2 4h20v16H2z" fill="#a0bad2" />
      <path d="M3 8h18v11H3z" fill="#fffdf3" />
      <path
        d="M9 11l-4 3 4 3m6-6l4 3-4 3m-2-7l-2 8"
        fill="none"
        strokeWidth="1.6"
      />
      <path d="M4 6h3m10 0h3" />
    </>
  ),
  verify: (
    <>
      <path d="M5 3h15v18H5z" fill="#fffdf3" />
      <path d="M9 2h7v3H9z" fill="#a0bad2" />
      <path
        d="M8 10l2 2 6-5M8 16l2 2 6-5"
        strokeWidth="2"
        stroke="var(--cycle-green)"
        fill="none"
      />
      <path d="M14 11h4m-4 6h4" />
    </>
  ),
  rules: (
    <>
      <path d="M1 5l7-1 4 2 4-2 7 1v15l-7-1-4 2-4-2-7 1z" fill="#a0bad2" />
      <path d="M3 3h5l4 2 4-2h5v14h-5l-4 2-4-2H3z" fill="#fffdf3" />
      <path d="M12 5v14M5 7h4m-4 3h4m-4 3h3m7-6h4m-4 3h4m-4 3h3" fill="none" />
      <path d="M15 3h3v6l-1.5-1.5L15 9z" fill="#f4d276" />
    </>
  ),
  commit: (
    <>
      <path d="M4 2h14l3 3v16H4z" fill="#a0bad2" />
      <path d="M8 2h9v6H8zM7 12h11v9H7z" fill="#fffdf3" />
      <path d="M14 3v4m-5 8h7m-7 3h5" strokeWidth="1.3" />
    </>
  ),
  next: (
    <>
      <circle cx="10" cy="10" r="8" fill="#a0bad2" />
      <circle cx="10" cy="10" r="6" fill="#fffdf3" />
      <path d="M15 16l2-2 6 6-3 3z" fill="#f4d276" />
      <path d="M7 7h6M7 10h4m-4 3h5" />
    </>
  ),
  prompt: (
    <>
      <path d="M3 2h12l4 4v16H3z" fill="#fffdf3" />
      <path d="M15 2v5h4M6 9h8m-8 3h5m-5 3h3m-3 3h3" fill="none" />
      <path d="M11 19l1-4L20 7l3 3-8 8z" fill="#f4d276" />
      <path d="M18 9l3 3m-9 3l3 3" />
    </>
  ),
  folder: (
    <>
      <path d="M1 5h9l2 2h10v13H1z" fill="#f4d276" />
      <path d="M3 9h16v9H3z" fill="#fffdf3" />
      <path d="M1 20l3-9h19l-3 9z" fill="#f4d276" />
      <path d="M5 12h16" stroke="#fffdf3" />
    </>
  ),
};
const glyphs = {
  gear: (
    <>
      <circle cx="8" cy="8" r="2.2" />
      <path d="M6.4 1h3.2l.5 2.1 1.1.6 2.1-.5 1.6 2.7-1.6 1.6v1.1l1.6 1.5-1.6 2.8-2.1-.6-1.1.6-.5 2.1H6.4L6 13l-1.2-.7-2.1.6-1.6-2.8 1.6-1.5V7.4L1.1 6l1.6-2.8 2.1.5L6 3.1z" />
    </>
  ),
  check: (
    <>
      <path d="M2 8l4 4 8-9" strokeWidth="2.1" />
    </>
  ),
  pause: (
    <>
      <path d="M5 3v10m6-10v10" strokeWidth="3" />
    </>
  ),
  start: (
    <>
      <path d="M4 2l10 6-10 6z" fill="currentColor" />
    </>
  ),
  back: (
    <>
      <path d="M14 8H2m5-5L2 8l5 5" />
    </>
  ),
  loop: (
    <>
      <path d="M3.3 6.3a5 5 0 0 1 9.4 0M10.5 6.3h2.2V4.1" />
      <path d="M12.7 9.7a5 5 0 0 1-9.4 0M5.5 9.7H3.3v2.2" />
    </>
  ),
  git: (
    <>
      <circle cx="8" cy="8" r="3.2" />
      <path d="M1 8h4m6 0h4" />
    </>
  ),
  ai: (
    <>
      <path d="M6 2l1.6 4.4L12 8l-4.4 1.6L6 14l-1.6-4.4L0 8l4.4-1.6zM13 0v5m-2.5-2.5h5" />
    </>
  ),
  open: (
    <>
      <path d="M3 13L13 3m-8 0h8v8" />
    </>
  ),
  folder: (
    <>
      <path d="M1.5 3.2h4.4l1.6 1.8h7v7.8h-13z" />
    </>
  ),
};

export function CycleIcon({ name }: { name: keyof typeof drawings }) {
  return (
    <svg
      aria-hidden="true"
      className="cycle-icon"
      viewBox="0 0 24 24"
      width="28"
      height="28"
      stroke="#26292a"
      strokeWidth="1.2"
      strokeLinejoin="round"
    >
      {drawings[name]}
    </svg>
  );
}

export function Glyph({ name }: { name: keyof typeof glyphs }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.45"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {glyphs[name]}
    </svg>
  );
}
