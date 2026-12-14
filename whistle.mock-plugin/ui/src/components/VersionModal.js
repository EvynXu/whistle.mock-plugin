import React, { useEffect, useState } from 'react';
import { Alert, Button, Descriptions, Divider, Modal, Space, Spin, Typography } from 'antd';
import ReactMarkdown from 'react-markdown';

const channels = [
  { key: 'latest', label: '正式版' },
  { key: 'beta', label: 'Beta 版' }
];

async function requestVersions(options) {
  const response = await fetch('/cgi-bin/plugin-versions', { cache: 'no-store', ...options });
  const data = await response.json();
  if (!response.ok) throw new Error(data.message || '请求失败');
  return data;
}

export default function VersionModal({ visible, onCancel }) {
  const [history, setHistory] = useState(null);
  const [versions, setVersions] = useState(null);
  const [loading, setLoading] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState('');
  const [installError, setInstallError] = useState('');
  const [installed, setInstalled] = useState('');
  const [installing, setInstalling] = useState(false);
  const [selection, setSelection] = useState(null);
  const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);

  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    setHistory(null);
    fetch('/cgi-bin/version', { signal: controller.signal, cache: 'no-store' })
      .then(response => response.json())
      .then(result => {
        if (controller.signal.aborted) return;
        const content = result.code === 0 && result.data?.content;
        setHistory(content ? content.replace(/^#\s*🔄?\s*版本更新记录\s*\n+/, '') : '');
      })
      .catch(() => {
        if (!controller.signal.aborted) setHistory('');
      });
    return () => controller.abort();
  }, [visible]);

  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    setVersions(null);
    setLoading(true);
    setError('');
    requestVersions({ signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setVersions(data);
    }).catch(() => {
      if (!controller.signal.aborted) setError('无法获取 npm 版本，请重试。');
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [visible, refresh]);

  async function install() {
    setInstalling(true);
    setInstallError('');
    try {
      const data = await requestVersions({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channel: selection.channel, target: selection.version })
      });
      setInstalled(data.installed);
      setSelection(null);
    } catch (error) {
      setInstallError(error instanceof SyntaxError ? '无法确认安装结果，请刷新页面检查当前版本。' : error.message);
    } finally {
      setInstalling(false);
    }
  }

  return (
    <Modal title="插件版本" open={visible} onCancel={() => !installing && onCancel()} width={800} footer={null}>
      <Space direction="vertical" size="middle" style={{ width: '100%' }}>
        <Descriptions column={1} size="small">
          <Descriptions.Item label="当前版本">v{versions?.current || __APP_VERSION__}</Descriptions.Item>
          {versions && channels.map(({ key, label }) => {
            const target = versions[key];
            return <Descriptions.Item key={key} label={label}>
              <Space wrap>
                {target ? `v${target}` : '暂无'}
                {target === versions.current && <span>当前版本</span>}
                {isLocal && target && target !== versions.current && <Button size="small" disabled={installing || !!installed} onClick={() => {
                  setInstallError('');
                  setSelection({ channel: key, label, version: target });
                }}>安装此版本</Button>}
              </Space>
            </Descriptions.Item>;
          })}
        </Descriptions>
        {loading && <Spin size="small" />}
        {error && <Alert type="error" showIcon message={error} />}
        {versions && !isLocal && <Alert type="info" showIcon message="请在 Whistle 所在电脑通过 localhost 或 127.0.0.1 打开插件后安装更新。" />}
        {installed && <Alert type="success" showIcon message={`已安装 v${installed}。如页面仍显示旧版本，请重启 Whistle 后刷新。`} />}
        <Button disabled={loading || installing} onClick={() => setRefresh(value => value + 1)}>刷新版本</Button>
      </Space>
      <Divider orientation="left">版本更新记录</Divider>
      <section aria-label="版本更新记录" style={{ maxHeight: '42vh', overflowY: 'auto', overflowWrap: 'anywhere' }}>
        {history === null && <Spin size="small" />}
        {history === '' && <Alert type="warning" showIcon message="无法读取版本更新记录，请重新打开弹窗重试。" />}
        {history && <ReactMarkdown components={{
          h2: ({ children }) => <Typography.Title level={5}>{children}</Typography.Title>
        }}>{history}</ReactMarkdown>}
      </section>
      <Modal
        title={selection ? `安装${selection.label} v${selection.version}` : '安装插件版本'}
        open={!!selection && visible}
        okText="确认安装"
        cancelText="取消"
        confirmLoading={installing}
        cancelButtonProps={{ disabled: installing }}
        closable={!installing}
        maskClosable={!installing}
        keyboard={!installing}
        onOk={install}
        onCancel={() => !installing && setSelection(null)}
      >
        <p>这会将正在运行的插件替换为所选版本。</p>
        {installError && <Alert type="error" showIcon message={installError} />}
      </Modal>
    </Modal>
  );
}
