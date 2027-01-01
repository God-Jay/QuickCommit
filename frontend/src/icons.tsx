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
/** Open in Separate Window: a window with an arrow out of it. */
export const SeparateWindow = ({ size = 14 }: P) => svg(size, <><path d="M8.5 2.5h-5a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-5" /><path d="M10 2.5h3.5V6" /><path d="M13.5 2.5L8 8" /></>);
/** Open in Main Window: a window with a docked panel. */
export const DockWindow = ({ size = 14 }: P) => svg(size, <><rect x="2.5" y="2.5" width="11" height="11" rx="1" /><path d="M2.5 9.5h11" /></>);
export const Refresh = ({ size = 14 }: P) => svg(size, <><path d="M13 8a5 5 0 1 1-1.5-3.6" /><path d="M13 2.5v3h-3" /></>);
// Expand All / Collapse All as in IntelliJ: chevrons pointing apart / together.
export const ExpandAll = ({ size = 14 }: P) => svg(size, <><path d="M5 6l3-3 3 3" /><path d="M5 10l3 3 3-3" /></>);
export const CollapseAll = ({ size = 14 }: P) => svg(size, <><path d="M5 2.5l3 3 3-3" /><path d="M5 13.5l3-3 3 3" /></>);
export const ChevronLeft = ({ size = 12 }: P) => svg(size, <path d="M10 4l-4 4 4 4" />);
export const Trash = ({ size = 14 }: P) => svg(size, <><path d="M2.5 4h11" /><path d="M6 4V2.5h4V4" /><path d="M4 4l.7 9.5h6.6L12 4" /><path d="M6.8 6.5v4.5" /><path d="M9.2 6.5v4.5" /></>);
/** Compare with Current: two opposite arrows. */
export const CompareIcon = ({ size = 14 }: P) => svg(size, <><path d="M14 5H7" /><path d="M9.5 2.5L7 5l2.5 2.5" /><path d="M2 11h7" /><path d="M6.5 8.5L9 11l-2.5 2.5" /></>);
/** Show Diff with Working Tree. */
export const DiffIcon = ({ size = 14 }: P) => svg(size, <><rect x="2" y="2.5" width="5" height="11" rx="1" /><rect x="9" y="2.5" width="5" height="11" rx="1" /><path d="M3.5 6h2" /><path d="M10.5 6h2" /><path d="M10.5 9h2" /></>);
export const StarIcon = ({ size = 14 }: P) => svg(size, <path d="M8 2l1.8 3.8 4.1.5-3 2.9.8 4.1L8 11.3l-3.7 2 .8-4.1-3-2.9 4.1-.5z" />);
/** Navigate Log to Branch Head: a target. */
export const TargetIcon = ({ size = 14 }: P) => svg(size, <><circle cx="8" cy="8" r="5" /><path d="M8 1.5v3" /><path d="M8 11.5v3" /><path d="M1.5 8h3" /><path d="M11.5 8h3" /></>);
export const FolderTree = ({ size = 14 }: P) => svg(size, <><path d="M2 3.5h4l1.2 1.5H14v7.5H2z" /></>);
export const ArrowUp = ({ size = 14 }: P) => svg(size, <><path d="M8 13V3" /><path d="M4 7l4-4 4 4" /></>);
export const ArrowDown = ({ size = 14 }: P) => svg(size, <><path d="M8 3v10" /><path d="M4 9l4 4 4-4" /></>);
export const ArrowLeft = ({ size = 14 }: P) => svg(size, <><path d="M13 8H3" /><path d="M7 4L3 8l4 4" /></>);
export const ArrowRight = ({ size = 14 }: P) => svg(size, <><path d="M3 8h10" /><path d="M9 4l4 4-4 4" /></>);
export const Folder = ({ size = 14 }: P) => svg(size, <path d="M1.8 4h4.2l1.3 1.5h6.9v7H1.8z" />);
// A window with a title bar, unlike the Console's plain box.
export const TerminalIcon = ({ size = 14 }: P) => svg(size, <><rect x="1.8" y="2.2" width="12.4" height="11.6" rx="1.6" /><path d="M1.8 5h12.4" /><path d="M4.5 7.6l2 1.6-2 1.6" /><path d="M8 11.2h3.5" /></>);
export const File = ({ size = 14 }: P) => svg(size, <><path d="M4 1.8h5l3 3v9.4H4z" /><path d="M9 1.8v3h3" /></>);
export const BranchIcon = ({ size = 14 }: P) => svg(size, <><circle cx="5" cy="3.5" r="1.6" /><circle cx="5" cy="12.5" r="1.6" /><circle cx="11" cy="5" r="1.6" /><path d="M5 5.1v5.8" /><path d="M11 6.6c0 3-3.2 2.8-5.4 4.6" /></>);
export const Sun = ({ size = 14 }: P) => svg(size, <><circle cx="8" cy="8" r="2.8" /><path d="M8 1.5v1.3M8 13.2v1.3M1.5 8h1.3M13.2 8h1.3M3.4 3.4l.9.9M11.7 11.7l.9.9M3.4 12.6l.9-.9M11.7 4.3l.9-.9" /></>);
export const Moon = ({ size = 14 }: P) => svg(size, <path d="M13.2 9.6A5.6 5.6 0 0 1 6.4 2.8a5.6 5.6 0 1 0 6.8 6.8z" />);
export const Plus = ({ size = 14 }: P) => svg(size, <><path d="M8 3v10" /><path d="M3 8h10" /></>);
export const Close = ({ size = 12 }: P) => svg(size, <><path d="M4 4l8 8" /><path d="M12 4l-8 8" /></>);
export const Home = ({ size = 14 }: P) => svg(size, <><path d="M2.5 7.5L8 3l5.5 4.5" /><path d="M4 6.5V13h8V6.5" /></>);
export const CommitIcon = ({ size = 16 }: P) => svg(size, <><circle cx="8" cy="8" r="2.6" /><path d="M1.5 8h3.9" /><path d="M10.6 8h3.9" /></>);
export const LogIcon = ({ size = 16 }: P) => svg(size, <><circle cx="4" cy="3.5" r="1.4" /><circle cx="4" cy="12.5" r="1.4" /><path d="M4 5v6" /><path d="M7.5 3.5h6" /><path d="M7.5 8h6" /><path d="M7.5 12.5h6" /></>);
export const ProjectIcon = ({ size = 16 }: P) => svg(size, <><path d="M2 3h4l1.2 1.5H14V13H2z" /><path d="M2 6.5h12" /></>);
/** A funnel: the time filter. */
export const Filter = ({ size = 14 }: P) => svg(size, <path d="M2.5 3h11L9.2 8.2v4.3l-2.4 1.2V8.2z" />);
export const More = ({ size = 14 }: P) => svg(size, <><circle cx="3.5" cy="8" r=".6" /><circle cx="8" cy="8" r=".6" /><circle cx="12.5" cy="8" r=".6" /></>);
