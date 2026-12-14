jest.mock('axios', () => ({ get: jest.fn() }));
jest.mock('child_process', () => ({ execFile: jest.fn() }));

const axios = require('axios');
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const pkg = require('../package.json');
const { listVersions, installVersion } = require('../lib/plugin-versions');

function response() {
  const res = { set: jest.fn(), status: jest.fn(), json: jest.fn() };
  res.status.mockReturnValue(res);
  return res;
}

beforeEach(() => jest.resetAllMocks());
afterEach(() => jest.restoreAllMocks());

test('lists only the two registry channels and the running version', async () => {
  axios.get.mockResolvedValue({ data: { latest: '1.3.1', beta: '1.4.0-beta.8', next: '2.0.0' } });
  const res = response();
  await listVersions({}, res);
  expect(axios.get.mock.calls[0][0]).toBe('https://registry.npmjs.org/-/package/whistle.mock-plugins/dist-tags');
  expect(res.set).toHaveBeenCalledWith('Cache-Control', 'no-store');
  expect(res.json).toHaveBeenCalledWith({ current: pkg.version, latest: '1.3.1', beta: '1.4.0-beta.8' });
});

test('rejects arbitrary install targets before launching npm', async () => {
  const res = response();
  await installVersion({ body: { channel: 'beta', target: 'https://example.com/plugin.tgz' } }, res);
  expect(res.status).toHaveBeenCalledWith(400);
  expect(axios.get).not.toHaveBeenCalled();
  expect(execFile).not.toHaveBeenCalled();
});

test('rejects a version when the selected tag moved before installation', async () => {
  axios.get.mockResolvedValue({ data: { beta: '1.4.0-beta.9' } });
  const res = response();
  await installVersion({ body: { channel: 'beta', target: '1.4.0-beta.8' } }, res);
  expect(res.status).toHaveBeenCalledWith(409);
  expect(execFile).not.toHaveBeenCalled();
});

test('installs the exact npm version into the current global package and rejects concurrent updates', async () => {
  const npmCli = path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
  const manifest = path.resolve(__dirname, '../package.json');
  const globalRoot = path.resolve(__dirname, '../..', 'node_modules');
  const globalPackage = path.join(globalRoot, pkg.name);
  jest.spyOn(fs, 'realpathSync').mockImplementation(file => file === globalPackage ? path.dirname(manifest) : npmCli);
  jest.spyOn(fs, 'existsSync').mockImplementation(file => file === globalPackage);
  jest.spyOn(fs, 'lstatSync').mockReturnValue({ isSymbolicLink: () => false });
  const readFileSync = fs.readFileSync;
  const target = '1.4.0-beta.9';
  jest.spyOn(fs, 'readFileSync').mockImplementation((file, ...args) => (
    file === manifest ? JSON.stringify({ name: pkg.name, version: target }) : readFileSync(file, ...args)
  ));
  axios.get.mockResolvedValue({ data: { beta: target } });
  execFile.mockImplementationOnce((_node, _args, _options, callback) => {
    callback(null, { stdout: globalRoot });
  });
  execFile.mockImplementationOnce((_node, _args, _options, callback) => callback(null));

  const req = { body: { channel: 'beta', target }, app: { get: () => undefined } };
  const res = response();
  const concurrent = response();
  const update = installVersion(req, res);
  await installVersion(req, concurrent);
  await update;

  expect(concurrent.status).toHaveBeenCalledWith(409);
  expect(execFile.mock.calls[1][1]).toEqual([
    npmCli, 'install', '--global', `whistle.mock-plugins@${target}`, '--registry=https://registry.npmjs.org',
    '--ignore-scripts', '--fetch-retries=1', '--fetch-timeout=15000', '--no-audit', '--no-fund', '--cache', expect.any(String)
  ]);
  expect(res.json).toHaveBeenCalledWith({ installed: target });
});
