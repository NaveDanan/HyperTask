// Builds the Rust core process used by the Electron desktop app.
//   npm run build:core            debug build
//   npm run build:core -- --release
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { msvcRuntimeImports, readPeImports } from './HyperWindowsRuntimeImports.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rustLib = path.resolve(root, '../rust-lib');
const release = process.argv.includes('--release');
const windowsTarget = 'x86_64-pc-windows-msvc';

const env = { ...process.env, RUSTUP_TOOLCHAIN: process.env.RUSTUP_TOOLCHAIN ?? '1.85.0' };
const args = ['build', '-p', 'electron-core', '--features', 'file_reader'];
if (process.platform === 'win32') {
  // A clean Windows PC has no Visual C++ Redistributable, so the core carries its C runtime (MSVCP140,
  // VCRUNTIME140) instead of importing it. RUSTFLAGS would replace this flag; the import check below catches that.
  const targetFlags = 'CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_RUSTFLAGS';
  env[targetFlags] = [env[targetFlags], '-C target-feature=+crt-static'].filter(Boolean).join(' ');
  const localClang = 'C:\\Program Files (x86)\\Microsoft Visual Studio\\2022\\BuildTools\\VC\\Tools\\Llvm\\x64\\bin';
  const localVcpkg = 'D:\\Tools\\vcpkg';
  const localPkgconf = 'D:\\Tools\\pkgconf\\mingw64\\bin';
  if (!env.LIBCLANG_PATH && fs.existsSync(localClang)) env.LIBCLANG_PATH = localClang;
  if (!env.VCPKG_ROOT && fs.existsSync(localVcpkg)) env.VCPKG_ROOT = localVcpkg;
  const searchPaths = [fs.existsSync(localPkgconf) ? localPkgconf : '', path.join(process.env.USERPROFILE ?? '', '.cargo', 'bin'), env.Path ?? env.PATH ?? ''];
  env.Path = searchPaths.filter(Boolean).join(path.delimiter);
  args.push('--target', windowsTarget);
}
if (release) args.push('--release');

console.log(`cargo ${args.join(' ')}`);
const result = spawnSync('cargo', args, { cwd: rustLib, env, stdio: 'inherit', shell: process.platform === 'win32' });
if (result.status === 0 && process.platform === 'win32') {
  // Cargo config and CARGO_BUILD_TARGET_DIR can move the output, so ask Cargo where it built.
  const metadata = spawnSync('cargo', ['metadata', '--format-version', '1', '--no-deps'], { cwd: rustLib, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, shell: true });
  if (metadata.status !== 0) {
    console.error(`cargo metadata failed, so the core's Visual C++ runtime imports were not checked.\n${metadata.stderr ?? ''}`);
    process.exit(1);
  }
  const binary = path.join(JSON.parse(metadata.stdout).target_directory, windowsTarget, release ? 'release' : 'debug', 'hypertask_core.exe');
  const runtime = msvcRuntimeImports(readPeImports(fs.readFileSync(binary)));
  if (runtime.length > 0) {
    console.error(`${binary} imports ${runtime.join(', ')}, which only the Visual C++ Redistributable provides. Unset RUSTFLAGS so the crt-static target flag applies.`);
    process.exit(1);
  }
}
process.exit(result.status ?? 1);
