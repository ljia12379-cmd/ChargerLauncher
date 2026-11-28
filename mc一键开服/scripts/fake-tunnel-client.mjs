/**
 * 测试用的假隧道客户端。
 * 模仿真实客户端的行为：启动时打印几行日志，然后保持运行直到被杀掉，
 * 用来验证面板的「已有客户端」模式：进程管理、日志接管、状态机。
 */
console.log('info: loading configuration...');
console.log('info: login to server success');
console.log('info: [mc-test] start proxy success');
console.log('隧道已启动，公网地址：cn-test-1.example.com:25565');

process.stdin.resume();

process.on('SIGTERM', () => {
  console.log('info: shutting down...');
  process.exit(0);
});

// 心跳，方便观察进程还活着
setInterval(() => console.log('info: heartbeat ok'), 5000);
