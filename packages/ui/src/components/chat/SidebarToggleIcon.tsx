export function SidebarToggleIcon({ side, expanded }: { side: 'left' | 'right'; expanded: boolean }) {
  const left = side === 'left';

  return (
    <svg aria-hidden="true" className="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      {expanded && <rect x={left ? 2 : 15} y="3" width="7" height="18" rx="1" fill="currentColor" fillOpacity="0.38" stroke="none" />}
      <rect x="2" y="3" width="20" height="18" rx="2" />
      <path d={left ? 'M9 3v18' : 'M15 3v18'} />
    </svg>
  );
}
