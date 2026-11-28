/** 客户端事件总线：SSE 事件在这里二次分发，供视图订阅。 */
const listeners = new Set();

export const bus = {
  on(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  off(fn) {
    listeners.delete(fn);
  },
  emit(event) {
    for (const fn of listeners) {
      try {
        fn(event);
      } catch (err) {
        console.error('event listener failed', err);
      }
    }
  },
};
