import React, { useEffect, useMemo, useState } from 'react';
import { FlaskConical, Play, Loader2, Copy, Trash2 } from 'lucide-react';
import { useServerData } from '@/hooks/useServerData';
import { callTool } from '@/services/toolService';

type Tool = {
  name: string;
  description?: string;
  inputSchema?: any;
  enabled?: boolean;
};

const cardStyle: React.CSSProperties = {
  border: '1px solid var(--hub-line-2)',
  borderRadius: 12,
  background: 'var(--hub-surface)',
};

/** 将字符串中的转义换行还原为真实换行，便于阅读 */
function unescapeText(text: string): string {
  if (!text) return '';
  if (text.includes('\n')) return text;
  return text
    .replace(/\\\\n/g, '\n')
    .replace(/\\\\t/g, '  ')
    .replace(/\\n/g, '\n')
    .replace(/\\t/g, '  ')
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, '\\');
}

/** 文本美化：去除双重转义，JSON 内容自动缩进 */
function prettifyText(text: string): string {
  const unescaped = unescapeText(text).trim();
  if (!unescaped) return '';
  const looksJson =
    (unescaped.startsWith('{') && unescaped.endsWith('}')) ||
    (unescaped.startsWith('[') && unescaped.endsWith(']'));
  if (looksJson) {
    try {
      return JSON.stringify(JSON.parse(unescaped), null, 2);
    } catch {
      return unescaped;
    }
  }
  return unescaped;
}

/** 将 MCP 工具返回结果转换为可读文本 */
function formatToolResult(result: any): string {
  if (result == null) return '';
  const content = result.content;
  if (Array.isArray(content)) {
    const parts = content
      .map((item: any) => {
        if (item && item.type === 'text' && typeof item.text === 'string') {
          return prettifyText(item.text);
        }
        return JSON.stringify(item, null, 2);
      })
      .filter(Boolean);
    return parts.join('\n\n');
  }
  if (typeof result === 'string') return prettifyText(result);
  return JSON.stringify(result, null, 2);
}

function initialValues(schema: any): Record<string, any> {
  const properties = schema?.properties || {};
  const values: Record<string, any> = {};
  for (const [key, prop] of Object.entries<any>(properties)) {
    if (prop?.default !== undefined) {
      values[key] =
        prop.type === 'array' && Array.isArray(prop.default)
          ? prop.default.join(', ')
          : prop.type === 'object'
            ? JSON.stringify(prop.default, null, 2)
            : prop.default;
    } else if (prop?.type === 'boolean') {
      values[key] = false;
    } else if (prop?.type === 'array' || prop?.type === 'object') {
      values[key] = '';
    } else {
      values[key] = '';
    }
  }
  return values;
}

function buildArguments(schema: any, values: Record<string, any>): Record<string, any> {
  const properties = schema?.properties || {};
  const args: Record<string, any> = {};
  for (const [key, prop] of Object.entries<any>(properties)) {
    const raw = values[key];
    if (prop?.type === 'boolean') {
      args[key] = Boolean(raw);
      continue;
    }
    if (prop?.type === 'number' || prop?.type === 'integer') {
      if (raw === '' || raw === undefined || raw === null) continue;
      const num = Number(raw);
      if (Number.isNaN(num)) throw new Error(`参数「${key}」必须是数字`);
      args[key] = num;
      continue;
    }
    if (prop?.type === 'array') {
      if (typeof raw === 'string') {
        const list = raw
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean);
        if (list.length === 0) continue;
        args[key] =
          prop.items?.type === 'number' || prop.items?.type === 'integer'
            ? list.map((item) => Number(item))
            : list;
      } else if (Array.isArray(raw)) {
        args[key] = raw;
      }
      continue;
    }
    if (prop?.type === 'object') {
      if (typeof raw === 'string') {
        if (!raw.trim()) continue;
        try {
          args[key] = JSON.parse(raw);
        } catch {
          throw new Error(`参数「${key}」不是合法的 JSON 对象`);
        }
      } else if (raw !== undefined) {
        args[key] = raw;
      }
      continue;
    }
    if (raw === '' || raw === undefined || raw === null) continue;
    args[key] = raw;
  }
  return args;
}

const PlaygroundPage: React.FC = () => {
  const { allServers } = useServerData({ refreshOnMount: true });
  const [serverName, setServerName] = useState('');
  const [toolName, setToolName] = useState('');
  const [values, setValues] = useState<Record<string, any>>({});
  const [running, setRunning] = useState(false);
  const [output, setOutput] = useState<string>('');
  const [rawResult, setRawResult] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<
    { id: number; time: string; server: string; tool: string; args: string; output: string; ok: boolean }[]
  >([]);

  const servers = useMemo(
    () => (allServers || []).filter((server: any) => (server.tools || []).length > 0),
    [allServers],
  );

  const currentServer = useMemo(
    () => servers.find((server: any) => server.name === serverName),
    [servers, serverName],
  );

  const tools: Tool[] = useMemo(
    () => ((currentServer as any)?.tools || []).filter((tool: Tool) => tool.enabled !== false),
    [currentServer],
  );

  const currentTool = useMemo(() => tools.find((tool) => tool.name === toolName), [tools, toolName]);

  const schema = currentTool?.inputSchema;
  const properties: Record<string, any> = schema?.properties || {};
  const requiredFields: string[] = Array.isArray(schema?.required) ? schema.required : [];
  const hasProperties = Object.keys(properties).length > 0;

  useEffect(() => {
    if (!serverName && servers.length > 0) setServerName(servers[0].name);
  }, [servers, serverName]);

  useEffect(() => {
    if (tools.length > 0 && !tools.some((tool) => tool.name === toolName)) {
      setToolName(tools[0].name);
      setValues(initialValues(tools[0].inputSchema));
    }
  }, [tools, toolName]);

  const selectTool = (name: string) => {
    setToolName(name);
    const tool = tools.find((item) => item.name === name);
    setValues(initialValues(tool?.inputSchema));
    setOutput('');
    setRawResult(null);
    setError(null);
  };

  const run = async () => {
    if (!currentServer || !currentTool) return;
    setError(null);
    setOutput('');
    setRawResult(null);

    const missing = requiredFields.filter((key) => {
      const value = values[key];
      return value === '' || value === undefined || value === null;
    });
    if (missing.length > 0) {
      setError(`请填写必填参数：${missing.join('、')}`);
      return;
    }

    let args: Record<string, any>;
    try {
      args = buildArguments(schema, values);
    } catch (e) {
      setError(e instanceof Error ? e.message : '参数格式不正确');
      return;
    }

    setRunning(true);
    try {
      const result = await callTool(
        { toolName: currentTool.name, arguments: args },
        (currentServer as any).name,
      );
      const text = formatToolResult(result) || (result.success ? '(empty result)' : '');
      if (!result.success) {
        const message = result.error || 'Tool call failed';
        setError(message);
        setHistory((prev) => [
          { id: Date.now(), time: new Date().toLocaleTimeString(), server: (currentServer as any).name, tool: currentTool.name, args: JSON.stringify(args), output: message, ok: false },
          ...prev,
        ].slice(0, 10));
      } else {
        setOutput(text);
        setRawResult(result.content);
        setHistory((prev) => [
          { id: Date.now(), time: new Date().toLocaleTimeString(), server: (currentServer as any).name, tool: currentTool.name, args: JSON.stringify(args), output: text, ok: true },
          ...prev,
        ].slice(0, 10));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '调用失败');
    } finally {
      setRunning(false);
    }
  };

  const renderField = (key: string, prop: any) => {
    const value = values[key];
    const required = requiredFields.includes(key);
    const placeholder = prop?.description || prop?.title || key;
    let control: React.ReactNode;

    if (Array.isArray(prop?.enum) && prop.enum.length > 0) {
      control = (
        <select
          className="hub-input w-full"
          value={value ?? ''}
          onChange={(e) => {
            const next = prop.type === 'number' || prop.type === 'integer' ? Number(e.target.value) : e.target.value;
            setValues((prev) => ({ ...prev, [key]: next }));
          }}
        >
          <option value="">请选择…</option>
          {prop.enum.map((option: any) => (
            <option key={String(option)} value={option}>
              {String(option)}
            </option>
          ))}
        </select>
      );
    } else if (prop?.type === 'boolean') {
      control = (
        <label className="flex items-center gap-2 text-sm" style={{ color: 'var(--hub-ink)' }}>
          <input
            type="checkbox"
            checked={Boolean(value)}
            onChange={(e) => setValues((prev) => ({ ...prev, [key]: e.target.checked }))}
          />
          {placeholder}
        </label>
      );
    } else if (prop?.type === 'number' || prop?.type === 'integer') {
      control = (
        <input
          type="number"
          className="hub-input w-full"
          value={value ?? ''}
          placeholder={placeholder}
          onChange={(e) => setValues((prev) => ({ ...prev, [key]: e.target.value }))}
        />
      );
    } else if (prop?.type === 'array') {
      control = (
        <textarea
          className="hub-input w-full"
          rows={2}
          value={value ?? ''}
          placeholder={prop?.items?.type === 'string' ? '多个值用英文逗号分隔' : 'JSON 数组，例如 [1,2,3]'}
          onChange={(e) => setValues((prev) => ({ ...prev, [key]: e.target.value }))}
        />
      );
    } else if (prop?.type === 'object') {
      control = (
        <textarea
          className="hub-input hub-mono w-full"
          rows={3}
          value={value ?? ''}
          placeholder={'JSON 对象，例如 {"key": "value"}'}
          onChange={(e) => setValues((prev) => ({ ...prev, [key]: e.target.value }))}
        />
      );
    } else {
      control = (
        <input
          type="text"
          className="hub-input w-full"
          value={value ?? ''}
          placeholder={placeholder}
          onChange={(e) => setValues((prev) => ({ ...prev, [key]: e.target.value }))}
        />
      );
    }

    return (
      <div key={key} className="space-y-1">
        <div className="flex items-center gap-1 text-xs" style={{ color: 'var(--hub-ink-2)' }}>
          <span className="hub-mono" style={{ color: 'var(--hub-ink)' }}>
            {prop?.title || key}
          </span>
          <span>({key})</span>
          {required && <span style={{ color: 'var(--hub-danger)' }}>*</span>}
        </div>
        {control}
      </div>
    );
  };

  const resetValues = () => {
    setValues(initialValues(currentTool?.inputSchema));
    setOutput('');
    setRawResult(null);
    setError(null);
  };

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div>
        <h1 className="flex items-center gap-2 text-lg font-semibold" style={{ color: 'var(--hub-ink)' }}>
          <FlaskConical className="h-5 w-5" />
          MCP 试炼场
        </h1>
        <p className="mt-1 text-sm" style={{ color: 'var(--hub-ink-2)' }}>
          选择一个 MCP 工具并填写参数，直接发起调用并查看返回结果。每次调用都会记录到活动日志。
        </p>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        {/* 左侧：调用配置 */}
        <div className="flex h-[600px] flex-col p-4" style={cardStyle}>
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
            <label className="block space-y-1">
              <span className="text-xs" style={{ color: 'var(--hub-ink-2)' }}>
                MCP 服务
              </span>
              <select
                className="hub-input w-full"
                value={serverName}
                onChange={(e) => {
                  setServerName(e.target.value);
                  setToolName('');
                  setValues({});
                  setOutput('');
                  setRawResult(null);
                  setError(null);
                }}
              >
                {servers.length === 0 && <option value="">暂无可用服务</option>}
                {servers.map((server: any) => (
                  <option key={server.name} value={server.name}>
                    {server.name}
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1">
              <span className="text-xs" style={{ color: 'var(--hub-ink-2)' }}>
                工具
              </span>
              <select
                className="hub-input w-full"
                value={toolName}
                onChange={(e) => selectTool(e.target.value)}
              >
                {tools.length === 0 && <option value="">暂无工具</option>}
                {tools.map((tool) => (
                  <option key={tool.name} value={tool.name}>
                    {tool.name}
                  </option>
                ))}
              </select>
            </label>

            {currentTool?.description && (
              <div className="space-y-1">
                <span className="text-xs" style={{ color: 'var(--hub-ink-2)' }}>
                  工具描述
                </span>
                <div
                  className="max-h-24 overflow-y-auto whitespace-pre-wrap break-words rounded-md p-2 text-xs leading-relaxed"
                  style={{ background: 'var(--hub-bg)', color: 'var(--hub-ink-2)' }}
                >
                  {currentTool.description}
                </div>
              </div>
            )}

            <div className="space-y-3">
              <span className="text-xs" style={{ color: 'var(--hub-ink-2)' }}>
                调用参数
              </span>
              {hasProperties ? (
                Object.entries(properties).map(([key, prop]) => renderField(key, prop))
              ) : (
                <p className="rounded-md p-2 text-xs" style={{ background: 'var(--hub-bg)', color: 'var(--hub-ink-2)' }}>
                  该工具无需参数
                </p>
              )}
            </div>
          </div>

          <div className="flex gap-2 pt-3" style={{ borderTop: '1px solid var(--hub-line-2)' }}>
            <button
              className="hub-btn hub-btn-primary flex-1"
              onClick={run}
              disabled={running || !currentServer || !currentTool}
            >
              {running ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
              {running ? '调用中…' : '运行'}
            </button>
            <button className="hub-btn" onClick={resetValues} disabled={running}>
              重置
            </button>
          </div>
        </div>

        {/* 右侧：输出 */}
        <div className="flex h-[600px] flex-col p-4" style={cardStyle}>
          <div className="mb-2 flex items-center justify-between">
            <span className="text-sm font-medium" style={{ color: 'var(--hub-ink)' }}>
              输出
            </span>
            {output && (
              <button
                className="flex items-center gap-1 text-xs"
                style={{ color: 'var(--hub-ink-2)' }}
                onClick={() => navigator.clipboard.writeText(output)}
              >
                <Copy className="h-3.5 w-3.5" /> 复制
              </button>
            )}
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto rounded-lg" style={{ background: 'var(--hub-bg)' }}>
            {error ? (
              <div
                className="whitespace-pre-wrap break-words p-3 text-sm"
                style={{ color: 'var(--hub-danger)' }}
              >
                {error}
              </div>
            ) : output ? (
              <pre
                className="whitespace-pre-wrap break-words p-3 font-mono text-xs leading-relaxed"
                style={{ color: 'var(--hub-ink)' }}
              >
                {output}
              </pre>
            ) : (
              <div className="flex h-full items-center justify-center text-sm" style={{ color: 'var(--hub-ink-2)' }}>
                点击「运行」查看工具返回结果
              </div>
            )}
          </div>

          {rawResult && (
            <details className="mt-3">
              <summary className="cursor-pointer text-xs" style={{ color: 'var(--hub-ink-2)' }}>
                查看原始返回
              </summary>
              <pre
                className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-lg p-2 font-mono text-[11px]"
                style={{ background: 'var(--hub-bg)', color: 'var(--hub-ink-2)' }}
              >
                {JSON.stringify(rawResult, null, 2)}
              </pre>
            </details>
          )}
        </div>
      </div>

      {/* 调用历史 */}
      {history.length > 0 && (
        <div className="p-4" style={cardStyle}>
          <div className="mb-2 flex items-center justify-between">
            <span className="text-sm font-medium" style={{ color: 'var(--hub-ink)' }}>
              本次会话调用记录
            </span>
            <button
              className="flex items-center gap-1 text-xs"
              style={{ color: 'var(--hub-ink-2)' }}
              onClick={() => setHistory([])}
            >
              <Trash2 className="h-3.5 w-3.5" /> 清空
            </button>
          </div>
          <div className="space-y-1">
            {history.map((item) => (
              <div
                key={item.id}
                className="flex items-center gap-3 rounded-md px-2 py-1.5 text-xs"
                style={{ background: 'var(--hub-bg)' }}
              >
                <span style={{ color: item.ok ? 'var(--hub-ok)' : 'var(--hub-danger)' }}>
                  {item.ok ? '成功' : '失败'}
                </span>
                <span className="hub-mono" style={{ color: 'var(--hub-ink-2)' }}>
                  {item.time}
                </span>
                <span className="hub-mono" style={{ color: 'var(--hub-ink)' }}>
                  {item.server} / {item.tool}
                </span>
                <span className="flex-1 truncate" style={{ color: 'var(--hub-ink-2)' }}>
                  {item.output}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

export default PlaygroundPage;
