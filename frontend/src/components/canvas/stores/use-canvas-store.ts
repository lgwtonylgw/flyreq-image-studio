import { create } from "zustand";
import { persist, type PersistStorage, type StorageValue } from "zustand/middleware";

import { nanoid } from "nanoid";
import { localForageStorage } from "../lib/localforage-storage";
import type { CanvasBackgroundMode } from "../lib/canvas-theme";
import type { CanvasConnection, CanvasNodeData, ViewportTransform } from "../types";
import { LOCAL_FORAGE_KEYS } from "@/lib/storage-contract";
import type { CanvasAssistantSession } from '../types';

export type CanvasProject = {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  nodes: CanvasNodeData[];
  connections: CanvasConnection[];
  backgroundMode: CanvasBackgroundMode;
  showImageInfo: boolean;
  viewport: ViewportTransform;
  assistantSessions?: CanvasAssistantSession[];
};

type CanvasProjectPatch = Partial<Pick<CanvasProject, "nodes" | "connections" | "backgroundMode" | "showImageInfo" | "viewport" | 'assistantSessions'>>;

type CanvasStore = {
  hydrated: boolean;
  persistenceError: string | null;
  hydrationFailed: boolean;
  snapshotRevision: number;
  retrySave: () => void;
  projects: CanvasProject[];
  createProject: (title?: string) => string;
  importProject: (project: Partial<CanvasProject>) => string;
  openProject: (id: string) => CanvasProject | null;
  renameProject: (id: string, title: string) => void;
  deleteProjects: (ids: string[]) => void;
  replaceProjects: (projects: CanvasProject[]) => void;
  updateProject: (id: string, patch: CanvasProjectPatch) => void;
};

const initialViewport: ViewportTransform = { x: 0, y: 0, k: 1 };
const CANVAS_STORE_KEY = LOCAL_FORAGE_KEYS.canvasStore;
type PersistedCanvasState = Pick<CanvasStore, "projects">;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let queuedPersistState: PersistedCanvasState | null = null;
let pendingSave: { name: string; value: StorageValue<CanvasStore> } | null = null;
let saving = false;
let storageReadable = false;

/** 串行写入最新画布快照，输入待保存队列，返回保存完成状态并保留失败快照供重试。 */
async function savePendingCanvas(): Promise<void> {
  if (saving || !pendingSave) return;
  saving = true;
  try {
    while (pendingSave) {
      const snapshot: { name: string; value: StorageValue<CanvasStore> } = pendingSave;
      await localForageStorage.setItem(snapshot.name, JSON.stringify(snapshot.value));
      if (pendingSave === snapshot) pendingSave = null;
    }
    useCanvasStore.setState({ persistenceError: null });
  } catch (error) {
    useCanvasStore.setState({ persistenceError: error instanceof Error ? error.message : String(error) });
  } finally { saving = false; }
}

const canvasStorage: PersistStorage<CanvasStore> = {
  getItem: async (name) => {
    storageReadable = false;
    const value = await localForageStorage.getItem(name);
    if (!value) {
      storageReadable = true;
      return null;
    }
    const parsed = JSON.parse(value) as StorageValue<CanvasStore>;
    if (!Array.isArray(parsed.state?.projects)) throw new Error('Invalid canvas storage');
    queuedPersistState = parsed.state as PersistedCanvasState;
    storageReadable = true;
    return parsed;
  },
  setItem: (name, value) => {
    if (!storageReadable) return;
    const nextState = value.state as PersistedCanvasState;
    if (queuedPersistState && queuedPersistState.projects === nextState.projects) return;
    queuedPersistState = nextState;
    pendingSave = { name, value };
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      void savePendingCanvas();
    }, 400);
  },
  removeItem: (name) => localForageStorage.removeItem(name),
};

export const useCanvasStore = create<CanvasStore>()(
  persist(
    (set, get) => ({
      hydrated: false,
      persistenceError: null,
      hydrationFailed: false,
      snapshotRevision: 0,
      /** 重试最新失败快照，无输入，返回重新调度的保存任务。 */
      retrySave: () => { void savePendingCanvas(); },
      projects: [],
      createProject: (title = "未命名画布") => {
        const now = new Date().toISOString();
        const id = nanoid();
        const project: CanvasProject = {
          id,
          title,
          createdAt: now,
          updatedAt: now,
          nodes: [],
          connections: [],
          backgroundMode: "lines",
          showImageInfo: false,
          viewport: initialViewport,
        };
        set((state) => ({ projects: [project, ...state.projects] }));
        return id;
      },
      importProject: (source) => {
        const now = new Date().toISOString();
        const project: CanvasProject = {
          id: nanoid(),
          title: source.title || "导入画布",
          createdAt: source.createdAt || now,
          updatedAt: now,
          nodes: source.nodes || [],
          connections: source.connections || [],
          backgroundMode: source.backgroundMode || "lines",
          showImageInfo: source.showImageInfo || false,
          viewport: source.viewport || initialViewport,
          assistantSessions: source.assistantSessions,
        };
        set((state) => ({ projects: [project, ...state.projects] }));
        return project.id;
      },
      openProject: (id) => {
        return get().projects.find((item) => item.id === id) || null;
      },
      renameProject: (id, title) =>
        set((state) => ({
          projects: state.projects.map((project) => (project.id === id ? { ...project, title: title.trim() || project.title, updatedAt: new Date().toISOString() } : project)),
        })),
      deleteProjects: (ids) =>
        set((state) => {
          const projects = state.projects.filter((project) => !ids.includes(project.id));
          return { projects };
        }),
      /** 应用从远端下载的完整快照，输入项目列表，无返回值。编辑器按快照版本重新挂载。 */
      replaceProjects: (projects) => set((state) => ({ projects, snapshotRevision: state.snapshotRevision + 1 })),
      updateProject: (id, patch) =>
        set((state) => ({
          projects: state.projects.map((project) => (
            project.id === id && Object.entries(patch).some(([key, value]) => project[key as keyof CanvasProject] !== value)
              ? { ...project, ...patch, updatedAt: new Date().toISOString() }
              : project
          )),
        })),
    }),
    {
      name: CANVAS_STORE_KEY,
      storage: canvasStorage,
      partialize: (state) =>
        ({
          projects: state.projects,
        }) as StorageValue<CanvasStore>["state"],
      onRehydrateStorage: () => (_state, error) => {
        useCanvasStore.setState({ hydrated: true, hydrationFailed: Boolean(error) });
      },
    },
  ),
);
