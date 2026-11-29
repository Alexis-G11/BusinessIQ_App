/**
 * Tiny in-app event bus. Any screen that records money or stock calls
 * emitDataChanged(); the dashboard and alerts listen and refresh straight away.
 * (Changes made on other devices arrive through the dashboard's background polling.)
 */
export type DataTopic = 'sales' | 'payments' | 'expenses' | 'purchases' | 'products' | 'inventory' | 'any';

type Listener = (topic: DataTopic) => void;
const listeners = new Set<Listener>();

export function emitDataChanged(topic: DataTopic = 'any') {
  listeners.forEach((listener) => {
    try { listener(topic); } catch { /* a broken listener must not block others */ }
  });
}

export function onDataChanged(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
