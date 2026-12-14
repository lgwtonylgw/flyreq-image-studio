import { LOCAL_STORAGE_KEYS } from '../storage-contract';
import { builtinCallScripts } from './builtin/builtin';
import type { CallScript, ModelCapability } from './types';
import { getActivePlugins, pluginPoint } from '../plugin-runtime';

export type CallScriptLibrary = { scripts: CallScript[]; removedBuiltinIds: string[]; bindings: Record<string, string> };

/** 读取用户脚本及模型绑定，无输入，返回兼容旧配置的脚本库。 */
export function loadCallScriptLibrary(): CallScriptLibrary {
  try {
    const data = JSON.parse(localStorage.getItem(LOCAL_STORAGE_KEYS.callScripts) || '{}');
    return { scripts: Array.isArray(data.scripts) ? data.scripts.filter((script: CallScript) => script && typeof script.id === 'string' && typeof script.source === 'string') : [], removedBuiltinIds: Array.isArray(data.removedBuiltinIds) ? data.removedBuiltinIds : [], bindings: data.bindings && typeof data.bindings === 'object' ? data.bindings : {} };
  } catch { return { scripts: [], removedBuiltinIds: [], bindings: {} }; }
}

/** 保存脚本库，输入已编辑数据，返回持久化状态，失败时抛出原始错误。 */
export function saveCallScriptLibrary(value: CallScriptLibrary): void {
  localStorage.setItem(LOCAL_STORAGE_KEYS.callScripts, JSON.stringify(value));
}

/** 合并内置和用户覆盖脚本，输入脚本库和可选用途，返回唯一脚本数组。 */
export function listCallScripts(library = loadCallScriptLibrary(), capability?: ModelCapability): CallScript[] {
  const scripts = new Map(builtinCallScripts.filter(script => !library.removedBuiltinIds.includes(script.id)).map(script => [script.id, script]));
  for (const plugin of getActivePlugins()) {
    for (const item of plugin.contributions) {
      if (pluginPoint(item.point) !== 'builtin:call-scripts' || !item.id.startsWith(plugin.record.id + ':')) continue;
      const value = item.value as Omit<CallScript, 'id'>;
      if (value && typeof value.source === 'string' && typeof value.name === 'string' && ['text', 'image', 'video', 'audio'].includes(value.capability)) scripts.set(item.id, { ...value, id: item.id });
    }
  }
  for (const script of library.scripts) scripts.set(script.id, script);
  return [...scripts.values()].filter(script => !capability || script.capability === capability);
}

/** 查找模型绑定的调用脚本，输入用途和内部模型 ID，返回脚本或空值，绑定失效时抛错。 */
export function configuredCallScript(capability: ModelCapability, modelId: string): CallScript | undefined {
  const library = loadCallScriptLibrary();
  const id = library.bindings[`${capability}:${modelId}`];
  if (!id) return;
  const script = listCallScripts(library, capability).find(item => item.id === id);
  if (!script) throw new Error('SCRIPT_CONFIG_MISSING');
  return script;
}
