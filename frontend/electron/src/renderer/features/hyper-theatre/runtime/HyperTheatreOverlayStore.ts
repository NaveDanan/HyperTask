/** Host-drawn overlay state (toasts, confirm dialog, confetti) shared by the SDK and the shims. */
export interface HyperToast { id: number; text: string; undo?: () => void; tone: 'info' | 'danger' }
export interface HyperConfirm { id: number; text: string; resolve: (value: boolean) => void }

let nextId = 1;
const listeners = new Set<() => void>();
export const overlay = { toasts: [] as HyperToast[], confirms: [] as HyperConfirm[], bursts: 0 };
let snapshot = { ...overlay };

function publish() {
  snapshot = { toasts: [...overlay.toasts], confirms: [...overlay.confirms], bursts: overlay.bursts };
  for (const listener of [...listeners]) listener();
}

export const overlaySubscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const overlaySnapshot = () => snapshot;

export function hyperToast(text: unknown, options?: { undo?: () => void; tone?: 'info' | 'danger' }) {
  const toast: HyperToast = { id: nextId++, text: String(text ?? '').slice(0, 300), tone: options?.tone ?? 'info', ...(typeof options?.undo === 'function' ? { undo: options.undo } : {}) };
  overlay.toasts = [...overlay.toasts.slice(-3), toast];
  publish();
  setTimeout(() => hyperDismissToast(toast.id), toast.undo ? 6000 : 3600);
  return toast.id;
}

export function hyperDismissToast(id: number) {
  if (!overlay.toasts.some(toast => toast.id === id)) return;
  overlay.toasts = overlay.toasts.filter(toast => toast.id !== id);
  publish();
}

export function hyperConfirm(text: unknown): Promise<boolean> {
  return new Promise(resolve => {
    const id = nextId++;
    overlay.confirms = [...overlay.confirms, { id, text: String(text ?? '').slice(0, 500), resolve: value => {
      overlay.confirms = overlay.confirms.filter(item => item.id !== id);
      publish();
      resolve(value);
    } }];
    publish();
  });
}

export function hyperBurst() { overlay.bursts++; publish(); }
