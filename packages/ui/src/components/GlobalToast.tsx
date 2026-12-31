import { UI_LAYER } from './ui/layers';
import React, { useState, useEffect } from 'react';
import { Toast, type ToastTone } from './ui/toast';
import { motion, AnimatePresence } from 'framer-motion';

export interface ToastMessage {
  id: string;
  message: string;
  tone?: ToastTone;
  title?: string;
  durationMs?: number;
}

let toastListener: ((msg: ToastMessage) => void) | null = null;

export const globalToast = (
  message: string,
  tone: ToastTone = 'info',
  options: { title?: string; durationMs?: number } = {},
) => {
  if (toastListener) {
    toastListener({ id: Math.random().toString(), message, tone, ...options });
  }
};

export function Toaster() {
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  useEffect(() => {
    toastListener = (msg) => {
      setToasts(prev => [...prev, msg]);
      setTimeout(() => {
        setToasts(prev => prev.filter(t => t.id !== msg.id));
      }, msg.durationMs ?? 3500);
    };
    return () => {
      toastListener = null;
    };
  }, []);

  return (
    <div className={`${UI_LAYER.toast} fixed top-4 right-4 flex flex-col gap-2 pointer-events-none`}>
      <AnimatePresence>
        {toasts.map(t => (
          <motion.div
            key={t.id}
            initial={{ opacity: 0, y: -20, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, scale: 0.95, transition: { duration: 0.15 } }}
            className="min-w-[240px] max-w-[min(420px,calc(100vw-2rem))]"
          >
            <Toast tone={t.tone} title={t.title}
              onDismiss={() => setToasts(prev => prev.filter(x => x.id !== t.id))}>
              {t.message}
            </Toast>
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}
