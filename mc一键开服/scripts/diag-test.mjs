import { diagnoseClientError } from '../server/tunnel.js';
import { finish } from './_finish.mjs';

const cases = [
  ["token in login doesn't match token from configuration", 'bad-token'],
  ['token in login doesnt match token from configuration', 'bad-token'],
  ['token mismatch', 'bad-token'],
  ['\x1b[1;33m[W] connect to server error: session shutdown\x1b[0m', 'tls-mismatch'],
  ['invalid configuration in upstream client, make sure token and user was set correctly', 'non-standard-server'],
  ['connect: connection refused', 'refused'],
  ['dial tcp: i/o timeout', 'timeout'],
  ['lookup frp-art.com: no such host', 'dns'],
  ['remote port 22714 already used', 'port-taken'],
  ['完全无关的一行', 'unknown'],
];

let bad = 0;
for (const [text, want] of cases) {
  const d = diagnoseClientError(text);
  const ok = d.code === want;
  if (!ok) bad++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${want.padEnd(20)} -> ${d.code.padEnd(20)} ${d.title}`);
}
console.log(`\n${bad === 0 ? '全部通过' : bad + ' 项失败'}`);
finish(bad ? 1 : 0);
