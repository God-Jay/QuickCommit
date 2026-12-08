// Small stroke icons drawn for this app.
type P = { size?: number };

const svg = (size: number, children: React.ReactNode) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {children}
  </svg>
);

export const Chevron = ({ size = 12 }: P) => svg(size, <path d="M6 4l4 4-4 4" />);
export const ChevronDown = ({ size = 12 }: P) => svg(size, <path d="M4 6l4 4 4-4" />);
export const Minimize = ({ size = 14 }: P) => svg(size, <path d="M3.5 8h9" />);
export const Refresh = ({ size = 14 }: P) => svg(size, <><path d="M13 8a5 5 0 1 1-1.5-3.6" /><path d="M13 2.5v3h-3" /></>);
export const ExpandAll = ({ size = 14 }: P) => svg(size, <><path d="M4 6l4 4 4-4" /><path d="M4 2.5h8" /></>);
export const CollapseAll = ({ size = 14 }: P) => svg(size, <><path d="M4 10l4-4 4 4" /><path d="M4 13.5h8" /></>);
export const FolderTree = ({ size = 14 }: P) => svg(size, <><path d="M2 3.5h4l1.2 1.5H14v7.5H2z" /></>);
export const ArrowUp = ({ size = 14 }: P) => svg(size, <><path d="M8 13V3" /><path d="M4 7l4-4 4 4" /></>);
export const ArrowDown = ({ size = 14 }: P) => svg(size, <><path d="M8 3v10" /><path d="M4 9l4 4 4-4" /></>);
export const Folder = ({ size = 14 }: P) => svg(size, <path d="M1.8 4h4.2l1.3 1.5h6.9v7H1.8z" />);
export const File = ({ size = 14 }: P) => svg(size, <><path d="M4 1.8h5l3 3v9.4H4z" /><path d="M9 1.8v3h3" /></>);
export const BranchIcon = ({ size = 14 }: P) => svg(size, <><circle cx="5" cy="3.5" r="1.6" /><circle cx="5" cy="12.5" r="1.6" /><circle cx="11" cy="5" r="1.6" /><path d="M5 5.1v5.8" /><path d="M11 6.6c0 3-3.2 2.8-5.4 4.6" /></>);
export const Plus = ({ size = 14 }: P) => svg(size, <><path d="M8 3v10" /><path d="M3 8h10" /></>);
export const Close = ({ size = 12 }: P) => svg(size, <><path d="M4 4l8 8" /><path d="M12 4l-8 8" /></>);
export const Home = ({ size = 14 }: P) => svg(size, <><path d="M2.5 7.5L8 3l5.5 4.5" /><path d="M4 6.5V13h8V6.5" /></>);
export const CommitIcon = ({ size = 16 }: P) => svg(size, <><circle cx="8" cy="8" r="2.6" /><path d="M1.5 8h3.9" /><path d="M10.6 8h3.9" /></>);
export const LogIcon = ({ size = 16 }: P) => svg(size, <><circle cx="4" cy="3.5" r="1.4" /><circle cx="4" cy="12.5" r="1.4" /><path d="M4 5v6" /><path d="M7.5 3.5h6" /><path d="M7.5 8h6" /><path d="M7.5 12.5h6" /></>);
export const ProjectIcon = ({ size = 16 }: P) => svg(size, <><path d="M2 3h4l1.2 1.5H14V13H2z" /><path d="M2 6.5h12" /></>);
export const More = ({ size = 14 }: P) => svg(size, <><circle cx="3.5" cy="8" r=".6" /><circle cx="8" cy="8" r=".6" /><circle cx="12.5" cy="8" r=".6" /></>);
