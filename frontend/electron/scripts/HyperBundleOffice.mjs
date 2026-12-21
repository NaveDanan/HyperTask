// HyperTask by NaveDanan. Build-time dependencies only. Nothing runs at install or first use.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { access, copyFile, mkdir, mkdtemp, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const cache = path.join(root, '.cache', 'office-downloads');
const python = 'python-3.13.14-embed-amd64.zip';
const office = 'LibreOffice_26.8.3_Win_x86-64.msi';
const run = (command, args, options) => execFileSync(command, args, {
  cwd: root, windowsHide: true, stdio: 'inherit', timeout: 15 * 60_000, ...options,
});

async function digest(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function download(name, sha256, bases) {
  const file = path.join(cache, name);
  if (await digest(file).catch(() => '') === sha256) return file;
  const partial = file + '.' + process.pid + '.part';
  for (const base of bases) {
    try {
      const response = await fetch(base + name, { signal: AbortSignal.timeout(15 * 60_000) });
      if (response.status === 404) continue;
      if (!response.ok || !response.body) throw Error(name + ' download failed, HTTP ' + response.status);
      await pipeline(response.body, createWriteStream(partial, { flags: 'wx' }));
      if (await digest(partial) !== sha256) throw Error('Integrity check failed for ' + name);
      await rename(partial, file);
      return file;
    } finally {
      await rm(partial, { force: true });
    }
  }
  throw Error('No mirror available for ' + name);
}

// App-local deployment for LibreOffice and native Python wheels. Never require an installed redistributable.
async function crtDirectory() {
  if (process.env.HYPER_VC_CRT_DIR) return path.resolve(process.env.HYPER_VC_CRT_DIR);
  const vswhere = path.join(process.env['ProgramFiles(x86)'], 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
  const install = run(vswhere, ['-latest', '-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
    '-property', 'installationPath'], { stdio: 'pipe', encoding: 'utf8' }).trim();
  const parent = path.join(install, 'VC', 'Redist', 'MSVC');
  const [version] = (await readdir(parent)).filter(name => /^14\.\d+\.\d+$/.test(name))
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
  if (!version) throw Error('Set HYPER_VC_CRT_DIR to the VS x64 Microsoft.VC143.CRT redistributable directory.');
  return path.join(parent, version, 'x64', 'Microsoft.VC143.CRT');
}

export default async function bundleOffice({ electronPlatformName, appOutDir }) {
  if (electronPlatformName !== 'win32') return;
  if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('Build the Windows package on Windows x64.');
  const runtime = path.join(appOutDir, 'resources', 'artifact-runtime');
  await access(path.join(runtime, 'src', 'artifact_runtime', 'cli.py'));
  await mkdir(cache, { recursive: true });
  const zip = await download(python, '90b4e5b9898b72d744650524bff92377c367f44bd5fbd09e3148656c080ad907',
    ['https://www.python.org/ftp/python/3.13.14/']);
  const msi = await download(office, '0e6918c273eabbdbbd800ee0dacbbf130a14c13c2e4cec861b06dd59e015bf94', [
    'https://download.documentfoundation.org/libreoffice/stable/26.8.3/win/x86_64/',
    'https://downloadarchive.documentfoundation.org/libreoffice/old/26.8.3.2/win/x86_64/',
  ]);
  const temp = await mkdtemp(path.join(tmpdir(), 'HyperOffice-'));
  const interpreter = path.join(runtime, 'python');
  const renderer = path.join(runtime, 'libreoffice');
  try {
    const crt = await crtDirectory();
    await mkdir(interpreter);
    // Windows bsdtar reads ZIP files. Git Bash's GNU tar would read "D:\..." as a remote host.
    run(path.join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', zip, '-C', interpreter]);
    // The embedded distribution ignores registry/PYTHONPATH, and imports site only for pywin32's DLL bootstrap.
    await writeFile(path.join(interpreter, 'python313._pth'), 'python313.zip\n.\n../src\nLib/site-packages\nimport site\n');
    const requirements = path.join(temp, 'requirements.txt');
    run('uv', ['export', '--project', runtime, '--locked', '--no-dev', '--no-emit-project', '--output-file', requirements, '--quiet']);
    // System certificates let uv download through a TLS-inspecting proxy; --require-hashes still pins every wheel.
    run('uv', ['pip', 'install', '--system-certs', '--target', path.join(interpreter, 'Lib', 'site-packages'), '--python-version', '3.13',
      '--require-hashes', '--only-binary', ':all:', '--no-deps', '--link-mode', 'copy', '-r', requirements]);
    // An administrative image extracts the vendor MSI without registering Office or touching user settings.
    // msiexec requires the quotes around the property value, not the whole TARGETDIR argument.
    run('msiexec.exe', ['/a', '"' + msi + '"', '/qn', 'TARGETDIR="' + renderer + '"'], { windowsVerbatimArguments: true });
    await rm(path.join(renderer, office), { force: true });
    const program = path.join(renderer, 'program');
    for (const file of await readdir(crt)) {
      if (!file.toLowerCase().endsWith('.dll')) continue;
      // The Electron voice worker also loads native libraries linked against this runtime.
      for (const dir of [appOutDir, interpreter, program]) await copyFile(path.join(crt, file), path.join(dir, file));
    }
    await access(path.join(program, 'soffice.com'));
    run(path.join(interpreter, 'python.exe'), ['-I', '-B', '-X', 'utf8', path.join(root, 'scripts/HyperOfflineOfficeSmoke.py')], {
      cwd: temp,
      env: { SystemRoot: process.env.SystemRoot, TEMP: temp, TMP: temp, PATH: path.join(process.env.SystemRoot, 'System32'),
        USERPROFILE: temp, APPDATA: temp, LOCALAPPDATA: temp, UV_OFFLINE: '1' },
    });
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
