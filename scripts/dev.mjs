import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const isWindows = process.platform === 'win32';
const npmCmd = isWindows ? 'npm.cmd' : 'npm';

const children = [];
let exiting = false;

function startProcess(name, args, extraEnv = {}) {
  const child = spawn(npmCmd, args, {
    cwd: rootDir,
    stdio: 'inherit',
    shell: isWindows,
    env: {
      ...process.env,
      ...extraEnv
    }
  });

  child.on('exit', (code, signal) => {
    if (!exiting) {
      exiting = true;
      console.log(`\n[${name}] exited (code=${code ?? 'null'}, signal=${signal ?? 'none'}). Shutting down...`);
      shutdown(code ?? 0);
    }
  });

  child.on('error', (err) => {
    console.error(`[${name}] failed to start:`, err);
    if (!exiting) {
      exiting = true;
      shutdown(1);
    }
  });

  children.push(child);
  return child;
}

function shutdown(exitCode = 0) {
  for (const child of children) {
    if (!child.killed) {
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
    }
  }
  setTimeout(() => {
    process.exit(exitCode);
  }, 200);
}

process.on('SIGINT', () => {
  if (!exiting) {
    exiting = true;
    shutdown(0);
  }
});

process.on('SIGTERM', () => {
  if (!exiting) {
    exiting = true;
    shutdown(0);
  }
});

console.log('Starting Files Connect in development mode...');
startProcess('server', ['run', 'dev', '-w', 'server'], { PORT: '3001' });
startProcess('client', ['run', 'dev', '-w', 'client']);
