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
});
