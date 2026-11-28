/**
 * 测试脚本的安全退出。
 *
 * 别直接 process.exit()：Windows 上它会和 undici 里挂起的 keep-alive 连接抢时序，
 * 触发 libuv 断言 `!(handle->flags & UV_HANDLE_CLOSING)`，进程以
 * 0xC0000409（STATUS_STACK_BUFFER_OVERRUN）崩掉 —— 跑出来的日志看着像测试失败，
 * 其实只是退出姿势不对。
 *
 * 正确做法：只设 exitCode，再主动把全局 dispatcher 关掉，让事件循环自己空掉。
 */
export function finish(code = 0) {
  process.exitCode = code;
  try {
    // Node 内部的 undici 把全局 dispatcher 挂在全局 symbol 上
    const sym = Object.getOwnPropertySymbols(globalThis).find((s) => String(s).includes('undici'));
    if (sym) globalThis[sym]?.close?.();
  } catch {
    /* 拿不到就算了，最多多等几秒 */
  }
}
