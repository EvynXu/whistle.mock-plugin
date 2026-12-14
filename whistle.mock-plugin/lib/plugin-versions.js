const axios = require('axios');
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { promisify } = require('util');
const { name, version } = require('../package.json');

const registry = 'https://registry.npmjs.org';
const packageDir = path.resolve(__dirname, '..');
const run = promisify(execFile);
const releaseVersion = /^\d+\.\d+\.\d+(?:-[\da-z-]+(?:\.[\da-z-]+)*)?$/i;
let installing = false;

function validVersion(value) {
  return typeof value === 'string' && value.length <= 128 && releaseVersion.test(value);
}

async function getVersions() {
  const { data } = await axios.get(`${registry}/-/package/${name}/dist-tags`, {
    timeout: 8000,
    maxRedirects: 0,
    maxContentLength: 16384
  });
  const latest = validVersion(data?.latest) ? data.latest : null;
  const beta = validVersion(data?.beta) ? data.beta : null;
  return { current: version, latest, beta };
}

function findNpmCli() {
  const roots = [path.dirname(process.execPath), ...(process.env.PATH || '').split(path.delimiter).filter(Boolean)];
  for (const root of roots) {
    const candidate = process.platform === 'win32' ? path.join(root, 'node_modules/npm/bin/npm-cli.js') : path.join(root, 'npm');
    try {
      const resolved = fs.realpathSync(candidate);
      if (path.basename(resolved) === 'npm-cli.js') return resolved;
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
    }
  }
  return null;
}

async function installPackage(options, target, cache) {
  const cli = findNpmCli();
  if (!cli) throw new Error('npm unavailable');
  const customRoot = options?.config?.CUSTOM_PLUGIN_PATH;
  const customDir = customRoot && path.join(customRoot, name);
  const customPackage = customDir && path.join(customDir, 'node_modules', name);
  const args = [`${name}@${target}`, `--registry=${registry}`, '--ignore-scripts',
    '--fetch-retries=1', '--fetch-timeout=15000', '--no-audit', '--no-fund', '--cache', cache];
  const runNpm = (...params) => run(process.execPath, [cli, ...params], { windowsHide: true, cwd: cache });

  if (packageDir !== customPackage) {
    const { stdout } = await runNpm('root', '--global');
    const globalPackage = path.join(stdout.trim(), name);
    if (!fs.existsSync(globalPackage) || fs.lstatSync(globalPackage).isSymbolicLink() ||
        fs.realpathSync(globalPackage) !== packageDir) return false;
    try {
      fs.accessSync(path.dirname(packageDir), fs.constants.W_OK);
      fs.accessSync(packageDir, fs.constants.W_OK);
    } catch (error) {
      if (!customDir || !['EACCES', 'EPERM', 'EROFS'].includes(error.code)) throw error;
      return installCustom();
    }
    await runNpm('install', '--global', ...args);
    return checkInstalled(packageDir);
  }
  return installCustom();

  function checkInstalled(dir) {
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    if (manifest.name !== name || manifest.version !== target) throw new Error('Unexpected package version');
    return true;
  }

  async function installCustom() {
    fs.mkdirSync(customRoot, { recursive: true });
    const staging = fs.mkdtempSync(path.join(customRoot, '.mock-update-'));
    const backup = staging + '-previous';
    try {
      fs.writeFileSync(path.join(staging, 'package.json'), '{"private":true}');
      await runNpm('install', '--prefix', staging, '--save-exact', ...args);
      checkInstalled(path.join(staging, 'node_modules', name));
      const replacing = fs.existsSync(customDir);
      if (replacing) {
        if (packageDir !== customPackage || fs.lstatSync(customDir).isSymbolicLink()) return false;
        fs.renameSync(customDir, backup);
      }
      try {
        fs.renameSync(staging, customDir);
      } catch (error) {
        if (replacing) fs.renameSync(backup, customDir);
        throw error;
      }
      if (replacing) fs.rmSync(backup, { recursive: true, force: true });
      return true;
    } finally {
      fs.rmSync(staging, { recursive: true, force: true });
    }
  }
}

async function listVersions(req, res) {
  res.set('Cache-Control', 'no-store');
  try {
    res.json(await getVersions());
  } catch (error) {
    res.status(502).json({ message: '无法获取 npm 版本，请稍后重试。' });
  }
}

async function installVersion(req, res) {
  const { channel, target } = req.body || {};
  if ((channel !== 'latest' && channel !== 'beta') || !validVersion(target)) {
    return res.status(400).json({ message: '请选择有效的正式版或 Beta 版。' });
  }
  if (installing) return res.status(409).json({ message: '正在安装插件，请稍后再试。' });

  installing = true;
  try {
    const releases = await getVersions();
    if (releases[channel] !== target) {
      return res.status(409).json({ message: 'npm 的最新版本已变化，请刷新版本后重试。' });
    }
    const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'mockmaster-npm-'));
    try {
      const installed = await installPackage(req.app.get('pluginInstallOptions'), target, cache);
      if (!installed) {
        return res.status(409).json({ message: '当前安装位置无法从页面更新，请使用原安装方式更新。' });
      }
      res.json({ installed: target });
    } finally {
      fs.rmSync(cache, { recursive: true, force: true });
    }
  } catch (error) {
    console.error('[mock-plugin] 插件更新失败:', error.code || error.message);
    if (res.headersSent) return;
    const code = error.stderr?.match(/npm error code (\w+)/)?.[1] || error.code;
    const denied = ['EACCES', 'EPERM', 'EROFS'].includes(code);
    res.status(502).json({ message: denied ? '插件目录不可写，请检查 Whistle 用户目录权限。' :
      `安装失败（${code || 'npm'}），请检查 npm 连接和 Whistle 日志。` });
  } finally {
    installing = false;
  }
}

module.exports = { listVersions, installVersion };
