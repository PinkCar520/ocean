import { RefreshCw } from 'lucide-react';
import { Button } from './button';
import { EmptyState } from './empty-state';
import { OceanMark } from './ocean-mark';

type AppStatusProps = {
  title: string;
  description?: string;
} & (
  | { kind: 'loading'; retry?: never; retryLabel?: never }
  | { kind: 'error'; retry: () => void; retryLabel: string }
);

export function AppStatus(props: AppStatusProps) {
  const loading = props.kind === 'loading';
  return (
    <main className="flex min-h-screen w-full items-center justify-center bg-background px-6 text-foreground">
      <EmptyState
        className="w-full max-w-md"
        role={loading ? 'status' : undefined}
        icon={<OceanMark className={loading ? 'text-foreground motion-safe:animate-pulse' : 'text-foreground'} />}
        title={props.title}
        description={props.description}
        action={props.kind === 'error' ? (
          <Button type="button" variant="outline" onClick={props.retry}>
            <RefreshCw aria-hidden="true" />
            {props.retryLabel}
          </Button>
        ) : undefined}
      />
    </main>
  );
}
