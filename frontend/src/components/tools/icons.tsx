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
      <path d="M12.59 6.27L14.15 6.63L14.15 9.37L12.59 9.73L12.46 10.02L13.32 11.38L11.38 13.32L10.02 12.46L9.73 12.59L9.37 14.15L6.63 14.15L6.27 12.59L5.98 12.46L4.62 13.32L2.68 11.38L3.54 10.02L3.41 9.73L1.85 9.37L1.85 6.63L3.41 6.27L3.54 5.98L2.68 4.62L4.62 2.68L5.98 3.54L6.27 3.41L6.63 1.85L9.37 1.85L9.73 3.41L10.02 3.54L11.38 2.68L13.32 4.62L12.46 5.98Z" />
      <circle cx="8" cy="8" r="2" />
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
