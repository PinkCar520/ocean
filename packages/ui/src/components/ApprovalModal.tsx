import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogFooter } from './ui/dialog';
import { Button } from './ui/button';
import { ShieldAlert, ShieldCheck, ShieldX } from 'lucide-react';
import { useTranslation } from 'react-i18next';

interface ApprovalModalProps {
  request: {
    id: string;
    toolName: string;
    args: any;
  } | null;
  onRespond: (status: 'approved' | 'denied') => void;
  submitting?: boolean;
  responseError?: boolean;
}

export function ApprovalModal({ request, onRespond, submitting, responseError }: ApprovalModalProps) {
  const { t } = useTranslation();
  if (!request) return null;

  return (
    <Dialog open>
        <DialogContent
          showCloseButton={false}
          onEscapeKeyDown={event => event.preventDefault()}
          onPointerDownOutside={event => event.preventDefault()}
          className="w-[calc(100%_-_2rem)] max-w-md max-h-[90vh] overflow-auto p-0 gap-0"
        >
          {/* Header */}
          <div className="bg-primary/10 p-4 border-b border-border flex items-center gap-4">
            <div className="p-2 bg-card rounded-xl border border-border">
              <ShieldAlert className="size-4 text-primary" />
            </div>
            <div>
              <DialogTitle className="leading-6">{t('chat.run_approval.title')}</DialogTitle>
              <DialogDescription className="text-sm leading-relaxed text-muted-foreground">{t('chat.run_approval.description')}</DialogDescription>
            </div>
          </div>

          {/* Body */}
          <div className="p-4 space-y-3">
            <div className="bg-muted p-4 rounded-xl border border-border">
              <p className="text-xs font-medium text-muted-foreground mb-1">{t('chat.run_approval.tool')}</p>
              <p className="font-mono text-sm text-foreground font-medium">{request.toolName}</p>
            </div>
            
            <div className="bg-muted p-4 rounded-xl border border-border">
              <p className="text-xs font-bold text-muted-foreground/80 uppercase tracking-wider mb-1">{t('chat.run_approval.arguments')}</p>
              <pre className="font-mono text-xs text-foreground whitespace-pre-wrap max-h-32 overflow-auto">
                {JSON.stringify(request.args, null, 2)}
              </pre>
            </div>
          </div>

          {responseError && <p role="alert" className="px-4 pb-3 text-xs text-destructive">{t('chat.run_approval.error')}</p>}

          {/* Footer */}
          <DialogFooter className="p-4 border-t border-border flex-row gap-2 sm:space-x-0">
            <Button
              type="button" disabled={submitting}
              onClick={() => onRespond('denied')}
              variant="outline" className="flex-1 text-destructive hover:text-destructive"
            >
              <ShieldX className="w-4 h-4" />
              {t('chat.run_approval.deny')}
            </Button>
            <Button
              type="button" disabled={submitting}
              onClick={() => onRespond('approved')}
              className="flex-1 shadow-none"
            >
              <ShieldCheck className="w-4 h-4" />
              {t('chat.run_approval.approve')}
            </Button>
          </DialogFooter>
        </DialogContent>
    </Dialog>
  );
}
