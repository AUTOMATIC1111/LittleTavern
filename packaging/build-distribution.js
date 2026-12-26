import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readZipEntries, readZipEntry } from '../lib/zip.js';

if (process.platform !== 'win32' || process.arch !== 'x64') {
  throw new Error('The Little Tavern distribution build only supports Windows x64.');
}

const packagingDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(packagingDir, '..');
const outputDir = path.resolve(process.env.TAVERN_DIST_DIR || path.join(repoRoot, 'dist'));
const targetNames = {
  desktop: 'LittleTavern-desktop-win-x64',
  server: 'LittleTavern-server-win-x64'
};

function selectedTargets() {
  const requested = process.argv[2] || 'all';
  if (requested === 'all') return ['desktop', 'server'];
  if (!Object.hasOwn(targetNames, requested)) {
    throw new Error(`Unknown distribution target: ${requested}`);
  }
  return [requested];
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: repoRoot, stdio: 'inherit', ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} exited with status ${result.status}`);
  return result;
}

function capture(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    ...options
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} exited with status ${result.status}`);
  return result.stdout;
}

function resolveVersion() {
  const explicit = process.env.TAVERN_DIST_VERSION?.trim();
  if (explicit) {
    const normalized = explicit.startsWith('v') ? explicit : `v${explicit}`;
    if (!/^v[0-9][0-9A-Za-z._-]*$/.test(normalized)) {
      throw new Error(`Invalid distribution version: ${explicit}`);
    }
    return normalized;
  }
  const subject = capture('git', ['log', '-1', '--format=%s']).trim();
  if (!/^v[0-9]+$/.test(subject)) {
    throw new Error(`Cannot determine distribution version from commit message: ${JSON.stringify(subject)}. Set TAVERN_DIST_VERSION.`);
  }
  return subject;
}

function copyPath(stagingDir, relativePath, { optional = false } = {}) {
  const source = path.join(repoRoot, relativePath);
  if (!existsSync(source)) {
    if (optional) return false;
    throw new Error(`Missing build input: ${relativePath}`);
  }
  const destination = path.join(stagingDir, relativePath);
  mkdirSync(path.dirname(destination), { recursive: true });
  cpSync(source, destination, { recursive: true, preserveTimestamps: true, force: true });
  return true;
}

function overlayWorkingTree(stagingDir) {
  const listed = capture('git', ['ls-files', '-z', '--cached']);
  const present = new Set();
  for (const relative of listed.split('\0')) {
    if (!relative) continue;
    const source = path.join(repoRoot, relative);
    if (!existsSync(source)) continue;
    present.add(relative);
    const destination = path.join(stagingDir, relative);
    mkdirSync(path.dirname(destination), { recursive: true });
    cpSync(source, destination, { recursive: true, preserveTimestamps: true, force: true });
  }
  const cloned = capture('git', ['-C', stagingDir, 'ls-files', '-z']);
  for (const relative of cloned.split('\0')) {
    if (!relative || present.has(relative)) continue;
    const target = path.join(stagingDir, relative);
    rmSync(target, { force: true });
    let directory = path.dirname(target);
    while (directory !== stagingDir && directory.startsWith(stagingDir + path.sep)) {
      try {
        if (readdirSync(directory).length > 0) break;
        rmdirSync(directory);
      } catch {
        break;
      }
      directory = path.dirname(directory);
    }
  }
}

function powerShellLiteral(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function resolvePackage(packageName, fromDir) {
  const parts = packageName.split('/');
  let current = fromDir;
  while (true) {
    const candidate = path.join(current, 'node_modules', ...parts);
    if (existsSync(path.join(candidate, 'package.json'))) return candidate;
    if (current === repoRoot) return null;
    const parent = path.dirname(current);
    if (parent === current || (parent !== repoRoot && !parent.startsWith(repoRoot + path.sep))) return null;
    current = parent;
  }
}

function copySharpRuntime(stagingDir) {
  const copied = new Set();
  const copyPackage = (packageName, fromDir) => {
    const sourceDir = resolvePackage(packageName, fromDir);
    if (!sourceDir) throw new Error(`Missing build input for package: ${packageName}`);
    const relative = path.relative(repoRoot, sourceDir);
    if (copied.has(relative)) return sourceDir;
    copied.add(relative);
    const manifest = JSON.parse(readFileSync(path.join(sourceDir, 'package.json'), 'utf8'));
    copyPath(stagingDir, relative);
    for (const dependency of Object.keys(manifest.dependencies || {})) copyPackage(dependency, sourceDir);
    return sourceDir;
  };
  const sharpDir = copyPackage('sharp', repoRoot);
  const sharpPackage = JSON.parse(readFileSync(path.join(sharpDir, 'package.json'), 'utf8'));
  const platformPackage = `@img/sharp-${process.platform}-${process.arch}`;
  if (!Object.hasOwn(sharpPackage.optionalDependencies || {}, platformPackage)) {
    throw new Error(`sharp does not declare ${platformPackage} for this platform`);
  }
  copyPackage(platformPackage, sharpDir);
}

async function copyBundledBackgrounds(stagingDir) {
  const destinationRoot = path.join(stagingDir, 'extensions', 'backgrounds', 'backgrounds');
  mkdirSync(destinationRoot, { recursive: true });
  const manifest = JSON.parse(readFileSync(path.join(repoRoot, 'extensions', 'backgrounds', 'manifest.json'), 'utf8'));
  const sha256 = manifest.assets?.['backgrounds-1.zip']?.sha256;
  const candidates = [
    sha256 ? path.join(repoRoot, 'cache', 'extensions', 'backgrounds', sha256, 'backgrounds-1.zip') : '',
    path.join(repoRoot, 'extensions', 'backgrounds', 'backgrounds', 'backgrounds-1.zip')
  ].filter(Boolean);
  const archivePath = candidates.find(candidate => existsSync(candidate));
  if (!archivePath) throw new Error('Missing source backgrounds-1.zip archive');
  const entries = await readZipEntries(archivePath);
  const entry = entries.find(item => item.name === 'forest treehouse.jpg');
  if (!entry) throw new Error('Missing forest treehouse.jpg in backgrounds-1.zip');
  writeFileSync(path.join(destinationRoot, 'forest treehouse.jpg'), await readZipEntry(archivePath, entry));
}

async function setExecutableMetadata(executablePath, iconPath, version) {
  const ResEdit = await import('resedit');
  const executable = ResEdit.NtExecutable.from(readFileSync(executablePath), { ignoreCert: true });
  const resources = ResEdit.NtExecutableResource.from(executable);
  const iconFile = ResEdit.Data.IconFile.from(readFileSync(iconPath));
  const iconGroups = ResEdit.Resource.IconGroupEntry.fromEntries(resources.entries);
  const iconGroup = iconGroups[0];
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(
    resources.entries,
    iconGroup?.id ?? 1,
    iconGroup?.lang ?? 1033,
    iconFile.icons.map(item => item.data)
  );
  const versionInfo = ResEdit.Resource.VersionInfo.fromEntries(resources.entries)[0]
    ?? ResEdit.Resource.VersionInfo.create(1033, {}, [{ lang: 1033, codepage: 1200, values: {} }]);
  const language = versionInfo.getAvailableLanguages()[0] ?? { lang: 1033, codepage: 1200 };
  versionInfo.setFileVersion(version);
  versionInfo.setProductVersion(version);
  versionInfo.setStringValues(language, {
    CompanyName: 'Little Tavern',
    FileDescription: 'Little Tavern',
    InternalName: 'LittleTavern',
    OriginalFilename: 'LittleTavern.exe',
    ProductName: 'Little Tavern'
  });
  versionInfo.outputToResourceEntries(resources.entries);
  resources.outputResource(executable);
  writeFileSync(executablePath, Buffer.from(executable.generate()));
}

function sourceOriginUrl() {
  const result = spawnSync('git', ['-C', repoRoot, 'remote', 'get-url', 'origin'], { encoding: 'utf8' });
  if (result.status !== 0) return '';
  const raw = result.stdout.trim();
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    if (parsed.username || parsed.password) {
      parsed.username = '';
      parsed.password = '';
      return parsed.toString();
    }
  } catch {
  }
  return raw;
}

async function createStaging(targetName) {
  const stagingDir = path.join(outputDir, targetName);
  const zipPath = path.join(outputDir, `${targetName}.zip`);
  rmSync(stagingDir, { recursive: true, force: true });
  rmSync(zipPath, { force: true });
  mkdirSync(outputDir, { recursive: true });

  run('git', ['clone', '--no-hardlinks', '--quiet', repoRoot, stagingDir]);
  overlayWorkingTree(stagingDir);
  const sourceOrigin = sourceOriginUrl();
  if (sourceOrigin) {
    run('git', ['-C', stagingDir, 'remote', 'set-url', 'origin', sourceOrigin]);
  } else {
    const originCheck = spawnSync('git', ['-C', stagingDir, 'remote', 'get-url', 'origin'], { encoding: 'utf8' });
    if (originCheck.status === 0) run('git', ['-C', stagingDir, 'remote', 'remove', 'origin']);
  }
  copyPath(stagingDir, 'env', { optional: true });
  copySharpRuntime(stagingDir);
  copyPath(stagingDir, 'extensions/artifacts/objects', { optional: true });
  await copyBundledBackgrounds(stagingDir);
  return { stagingDir, zipPath };
}

function createArchive(stagingDir, zipPath, archiveName) {
  const tarExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  if (existsSync(tarExe)) {
    run(tarExe, ['-a', '-cf', zipPath, '-C', outputDir, archiveName], { cwd: outputDir });
  } else {
    run('powershell.exe', [
      '-NoProfile',
      '-Command',
      `Compress-Archive -Path ${powerShellLiteral(stagingDir)} -DestinationPath ${powerShellLiteral(zipPath)} -Force`
    ], { cwd: outputDir });
  }
  console.log(`Staged distribution: ${stagingDir}`);
  console.log(`Distribution archive: ${zipPath}`);
}

async function buildDesktop(archiveName) {
  const { stagingDir, zipPath } = await createStaging(archiveName);
  copyPath(stagingDir, 'packaging/node_modules/electron/dist');
  const electronDist = path.join(stagingDir, 'packaging', 'node_modules', 'electron', 'dist');
  rmSync(path.join(electronDist, 'debug.log'), { force: true });
  const originalElectronExe = path.join(electronDist, 'electron.exe');
  const renamedElectronExe = path.join(electronDist, 'LittleTavern.exe');
  if (!existsSync(originalElectronExe)) throw new Error('Missing packaging/node_modules/electron/dist/electron.exe');
  renameSync(originalElectronExe, renamedElectronExe);

  const stagedPackaging = path.join(stagingDir, 'packaging');
  const launcherScript = path.join(stagedPackaging, 'build-launcher.js');
  run(process.execPath, [launcherScript], { cwd: stagedPackaging });
  const builtLauncherExe = path.join(stagedPackaging, 'LittleTavern.exe');
  if (!existsSync(builtLauncherExe)) throw new Error('Launcher build did not produce LittleTavern.exe');
  const launcherExe = path.join(stagingDir, 'LittleTavern.exe');
  renameSync(builtLauncherExe, launcherExe);

  const packagingPackage = JSON.parse(readFileSync(path.join(stagedPackaging, 'package.json'), 'utf8'));
  const version = typeof packagingPackage.version === 'string' ? packagingPackage.version : '0.1.0';
  const iconPath = path.join(stagedPackaging, 'icon.ico');
  await setExecutableMetadata(renamedElectronExe, iconPath, version);
  await setExecutableMetadata(launcherExe, iconPath, version);
  createArchive(stagingDir, zipPath, archiveName);
}

async function buildServer(archiveName) {
  const { stagingDir, zipPath } = await createStaging(archiveName);
  const nodeSource = process.env.TAVERN_NODE_EXE
    ? path.resolve(process.env.TAVERN_NODE_EXE)
    : process.execPath;
  if (!existsSync(nodeSource)) throw new Error(`Missing Node executable: ${nodeSource}`);
  copyFileSync(nodeSource, path.join(stagingDir, 'node.exe'));
  copyFileSync(path.join(packagingDir, 'server', 'LittleTavern.cmd'), path.join(stagingDir, 'LittleTavern.cmd'));
  copyFileSync(path.join(packagingDir, 'server', 'launch.js'), path.join(stagingDir, 'launch.js'));
  createArchive(stagingDir, zipPath, archiveName);
}

const version = resolveVersion();
for (const target of selectedTargets()) {
  const archiveName = `${targetNames[target]}-${version}`;
  if (target === 'desktop') await buildDesktop(archiveName);
  else await buildServer(archiveName);
}
