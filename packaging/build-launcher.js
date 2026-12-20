import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'win32' || process.arch !== 'x64') {
  console.error('The launcher build only supports Windows x64.');
  process.exit(1);
}

const packagingDir = path.dirname(fileURLToPath(import.meta.url));
const sourcePath = path.join(packagingDir, 'launcher.c');
const resourcePath = path.join(packagingDir, 'launcher.rc');
const iconPath = path.join(packagingDir, 'icon.ico');
const outputPath = path.join(packagingDir, 'LittleTavern.exe');

function findVisualStudio() {
  const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const vswhere = path.join(programFilesX86, 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
  if (existsSync(vswhere)) {
    const result = spawnSync(
      vswhere,
      ['-latest', '-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64', '-property', 'installationPath'],
      { encoding: 'utf8', windowsHide: true }
    );
    const candidate = (result.stdout || '').trim().split(/\r?\n/)[0];
    if (candidate && existsSync(path.join(candidate, 'VC', 'Auxiliary', 'Build', 'vcvars64.bat'))) return candidate;
  }
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
  const fallbacks = [
    path.join(programFiles, 'Microsoft Visual Studio', '2022', 'Community'),
    path.join(programFiles, 'Microsoft Visual Studio', '2022', 'Professional'),
    path.join(programFiles, 'Microsoft Visual Studio', '2022', 'Enterprise'),
    path.join(programFiles, 'Microsoft Visual Studio', '2022', 'BuildTools'),
    path.join(programFilesX86, 'Microsoft Visual Studio', '2019', 'Community'),
    path.join(programFilesX86, 'Microsoft Visual Studio', '2019', 'Professional'),
    path.join(programFilesX86, 'Microsoft Visual Studio', '2019', 'Enterprise'),
    path.join(programFilesX86, 'Microsoft Visual Studio', '2019', 'BuildTools')
  ];
  return fallbacks.find(candidate => existsSync(path.join(candidate, 'VC', 'Auxiliary', 'Build', 'vcvars64.bat'))) || null;
}

const visualStudio = findVisualStudio();
if (!visualStudio) {
  console.error('Could not find a Visual Studio installation with the C++ x64 build tools.');
  process.exit(1);
}
if (!existsSync(iconPath)) {
  console.error(`Missing launcher icon: ${iconPath}`);
  process.exit(1);
}

const workDir = mkdtempSync(path.join(os.tmpdir(), 'little-tavern-launcher-'));
const objectPath = path.join(workDir, 'launcher.obj');
const compiledResourcePath = path.join(workDir, 'launcher.res');
const scriptPath = path.join(workDir, 'build.cmd');
const vcvars = path.join(visualStudio, 'VC', 'Auxiliary', 'Build', 'vcvars64.bat');

const script = [
  '@echo off',
  `call "${vcvars}" >nul`,
  'if errorlevel 1 exit /b 1',
  `rc /nologo /fo "${compiledResourcePath}" "${resourcePath}"`,
  'if errorlevel 1 exit /b 1',
  `cl /nologo /c /TC /O1 /GS- /Zl /W4 /DUNICODE /D_UNICODE /Fo:"${objectPath}" "${sourcePath}"`,
  'if errorlevel 1 exit /b 1',
  `link /nologo /NODEFAULTLIB /SUBSYSTEM:WINDOWS /ENTRY:LauncherEntry /OUT:"${outputPath}" /MANIFEST:NO /OPT:REF /OPT:ICF /INCREMENTAL:NO kernel32.lib user32.lib "${objectPath}" "${compiledResourcePath}"`
].join('\r\n');

let exitCode = 0;
try {
  writeFileSync(scriptPath, `${script}\r\n`);
  const result = spawnSync('cmd.exe', ['/d', '/c', scriptPath], { cwd: packagingDir, stdio: 'inherit', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    exitCode = result.status ?? 1;
  } else {
    console.log(`Built ${outputPath} with ${visualStudio}`);
  }
} finally {
  rmSync(workDir, { recursive: true, force: true });
}
if (exitCode !== 0) process.exit(exitCode);
