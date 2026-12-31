// Stroke icons for the history and files area, drawn for this app.
type P = { size?: number };

const svg = (size: number, children: React.ReactNode) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {children}
  </svg>
);

export const HistoryIcon = ({ size = 16 }: P) =>
  svg(size, <><path d="M2.5 8a5.5 5.5 0 1 0 1.6-3.9" /><path d="M2.5 2.5v2.2h2.2" /><path d="M8 5v3.2l2.2 1.4" /></>);
export const SearchIcon = ({ size = 14 }: P) => svg(size, <><circle cx="7" cy="7" r="4.2" /><path d="M10.2 10.2L13.5 13.5" /></>);
export const LocateIcon = ({ size = 14 }: P) =>
  svg(size, <><circle cx="8" cy="8" r="4.5" /><circle cx="8" cy="8" r="1.2" /><path d="M8 1.5v2" /><path d="M8 12.5v2" /><path d="M1.5 8h2" /><path d="M12.5 8h2" /></>);
export const SubmoduleIcon = ({ size = 14 }: P) => svg(size, <><path d="M1.8 4h4.2l1.3 1.5h6.9v7H1.8z" /><circle cx="8" cy="9" r="1.6" /></>);
/** A folder with a dot: folders whose name starts with ".". */
export const DotFolderIcon = ({ size = 14 }: P) =>
  svg(size, <><path d="M1.8 4h4.2l1.3 1.5h6.9v7H1.8z" /><circle cx="8" cy="9.2" r=".9" fill="currentColor" stroke="none" /></>);
export const SwapIcon = ({ size = 14 }: P) => svg(size, <><path d="M3 5.5h9.5" /><path d="M10 3l2.5 2.5L10 8" /><path d="M13 10.5H3.5" /><path d="M6 8l-2.5 2.5L6 13" /></>);
/** Markdown views: the text, text and preview side by side, the preview. */
export const TextViewIcon = ({ size = 14 }: P) => svg(size, <><path d="M3 4h10" /><path d="M3 7h10" /><path d="M3 10h10" /><path d="M3 13h6" /></>);
export const SplitViewIcon = ({ size = 14 }: P) => svg(size, <><rect x="2" y="2.5" width="12" height="11" rx="1" /><path d="M8 2.5v11" /><path d="M4 6h2" /><path d="M4 9h2" /></>);
export const PreviewIcon = ({ size = 14 }: P) => svg(size, <><path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8s-2.4 4.5-6.5 4.5S1.5 8 1.5 8z" /><circle cx="8" cy="8" r="2" /></>);
