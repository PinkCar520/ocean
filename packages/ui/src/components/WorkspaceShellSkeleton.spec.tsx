import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { WorkspaceShellSkeleton } from './WorkspaceShellSkeleton';

describe('WorkspaceShellSkeleton', () => {
  it('announces loading and renders the selected page placeholder', () => {
    const markup = renderToStaticMarkup(
      <WorkspaceShellSkeleton page="projects" label="Loading Ocean" />,
    );

    expect(markup).toContain('aria-busy="true"');
    expect(markup).toContain('role="status"');
    expect(markup).toContain('Loading Ocean');
    expect(markup).toContain('max-w-6xl');
  });

  it('draws the toggle footprint as an inert block, not a disabled button', () => {
    const markup = renderToStaticMarkup(<WorkspaceShellSkeleton page="chat" />);

    expect(markup).toContain('left-[22px]');
    expect(markup).toContain('aria-hidden="true"');
    expect(markup).not.toContain('<button');
  });

  it('moves the placeholder into the macOS titlebar for desktop', () => {
    const markup = renderToStaticMarkup(<WorkspaceShellSkeleton page="chat" isElectron isFullscreen />);

    expect(markup).toContain('left-[20px]');
    expect(markup).toContain('pointer-events-none');
  });
});
