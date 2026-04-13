/**
 * Windows + Git Bash / Cursor 集成终端：控制台常为系统代码页，
 * Node 按 UTF-8 输出中文会乱码。启动时尽量切到 UTF-8。
 * 若与终端冲突可设环境变量 ARIS_SKIP_CHCP=1。
 */
import { execSync } from 'node:child_process';

if (
  process.platform === 'win32' &&
  process.stdout.isTTY &&
  process.env.ARIS_SKIP_CHCP !== '1'
) {
  try {
    execSync('chcp 65001', { stdio: 'ignore' });
  } catch {
    /* ignore */
  }
}
