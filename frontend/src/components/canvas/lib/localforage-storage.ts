import localforage from "localforage";
import type { StateStorage } from "zustand/middleware";
import { LOCAL_FORAGE } from "@/lib/storage-contract";

const canvasStateStore = localforage.createInstance(LOCAL_FORAGE.canvasState);

export const localForageStorage: StateStorage = {
  getItem: async (name) => {
    if (typeof window === "undefined") return null;
    // 上次 IndexedDB 写入失败时，本地存储保存的是最新快照，读取时优先恢复。
    let fallback: string | null = null;
    try { fallback = window.localStorage.getItem(name); } catch { /* 隐私模式可能禁用本地存储，继续读取数据库。 */ }
    if (fallback) return fallback;
    return (await canvasStateStore.getItem<string>(name)) || null;
  },
  setItem: async (name, value) => {
    if (typeof window === "undefined") return;
    try {
      await canvasStateStore.setItem(name, value);
    } catch {
      window.localStorage.setItem(name, value);
      return;
    }
    try { window.localStorage.removeItem(name); } catch { /* 数据库已保存成功，无须写入备用存储。 */ }
  },
  removeItem: async (name) => {
    if (typeof window === "undefined") return;
    try {
      await canvasStateStore.removeItem(name);
      window.localStorage.removeItem(name);
    } catch {
      window.localStorage.removeItem(name);
    }
  },
};
