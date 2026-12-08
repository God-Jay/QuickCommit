// Small stroke icons drawn for this app.
type P = { size?: number };

const svg = (size: number, children: React.ReactNode) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {children}
  </svg>
);

export const Chevron = ({ size = 12 }: P) => svg(size, <path d="M6 4l4 4-4 4" />);
export const Refresh = ({ size = 14 }: P) => svg(size, <><path d="M13 8a5 5 0 1 1-1.5-3.6" /><path d="M13 2.5v3h-3" /></>);
export const ExpandAll = ({ size = 14 }: P) => svg(size, <><path d="M4 6l4 4 4-4" /><path d="M4 2.5h8" /></>);
export const CollapseAll = ({ size = 14 }: P) => svg(size, <><path d="M4 10l4-4 4 4" /><path d="M4 13.5h8" /></>);
export const FolderTree = ({ size = 14 }: P) => svg(size, <><path d="M2 3.5h4l1.2 1.5H14v7.5H2z" /></>);
export const ArrowUp = ({ size = 14 }: P) => svg(size, <><path d="M8 13V3" /><path d="M4 7l4-4 4 4" /></>);
export const ArrowDown = ({ size = 14 }: P) => svg(size, <><path d="M8 3v10" /><path d="M4 9l4 4 4-4" /></>);
export const Folder = ({ size = 14 }: P) => svg(size, <path d="M1.8 4h4.2l1.3 1.5h6.9v7H1.8z" />);
export const File = ({ size = 14 }: P) => svg(size, <><path d="M4 1.8h5l3 3v9.4H4z" /><path d="M9 1.8v3h3" /></>);
