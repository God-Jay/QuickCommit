// Icons for the tools area, drawn in the same stroke style as ../../icons.tsx.
type P = { size?: number };

const svg = (size: number, children: React.ReactNode) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {children}
  </svg>
);

export const GearIcon = ({ size = 14 }: P) =>
  svg(
    size,
    <>
      <circle cx="8" cy="8" r="2.2" />
      <path d="M8 1.8v1.8M8 12.4v1.8M1.8 8h1.8M12.4 8h1.8M3.6 3.6l1.3 1.3M11.1 11.1l1.3 1.3M3.6 12.4l1.3-1.3M11.1 4.9l1.3-1.3" />
    </>,
  );

export const StashIcon = ({ size = 16 }: P) =>
  svg(
    size,
    <>
      <path d="M2.5 6.5h11v6.5h-11z" />
      <path d="M4 4.5h8" />
      <path d="M5.5 2.5h5" />
      <path d="M6 9h4" />
    </>,
  );

export const ConsoleIcon = ({ size = 16 }: P) =>
  svg(
    size,
    <>
      <path d="M2 3h12v10H2z" />
      <path d="M4.5 6.5l2 1.5-2 1.5" />
      <path d="M8 10.5h3.5" />
    </>,
  );
