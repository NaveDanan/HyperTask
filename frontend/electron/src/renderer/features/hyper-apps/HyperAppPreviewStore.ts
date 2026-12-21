/** A frame-local snapshot. A preview can initialize and edit it without reaching
 * the saved app, clearing Undo, or changing another preview's reads. */
export function hyperAppPreviewStore(saved: Record<string, unknown>) {
  let data: Record<string, unknown> = structuredClone(saved);
  return {
    get data() { return data; },
    change(key: string, value: unknown) {
      data = { ...data, [key]: structuredClone(value) };
      return true;
    },
  };
}
