import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const versionPath = resolve(rootDir, 'version.json');
const rootPkgPath = resolve(rootDir, 'package.json');
const clientPkgPath = resolve(rootDir, 'client', 'package.json');

const isHook = process.argv.includes('--hook');

if (isHook) {
  if (process.env.SKIP_VERSION_BUMP === '1') {
    process.exit(0);
  }
  const staged = execSync('git diff --cached --name-only', {
    cwd: rootDir,
    encoding: 'utf8'
  });
  const stagedFiles = staged.split(/\r?\n/).map((line) => line.trim());
  if (stagedFiles.includes('version.json')) {
    process.exit(0);
  }
}

const current = JSON.parse(readFileSync(versionPath, 'utf8'));
const next = {
  major: Number(current.major) || 1,
  minor: (Number(current.minor) || 0) + 1
};

writeFileSync(versionPath, `${JSON.stringify(next, null, 2)}\n`, 'utf8');

const semver = `${next.major}.${next.minor}.0`;
for (const pkgPath of [rootPkgPath, clientPkgPath]) {
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  pkg.version = semver;
  writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
}

if (isHook) {
  execSync('git add version.json package.json client/package.json', {
    cwd: rootDir,
    stdio: 'inherit'
  });
}

console.log(`[version] Bumped to v${next.major}.${next.minor}`);
