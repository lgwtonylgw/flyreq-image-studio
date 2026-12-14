"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Download, FolderOpen, Layers, ListChecks, Plus, Trash2, Upload } from "lucide-react";
import { useI18n } from "@/components/LanguageProvider";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { CanvasEditor } from "./CanvasEditor";
import { CanvasThumbnail } from "./components/canvas-thumbnail";
import { useCanvasStore, type CanvasProject } from "./stores/use-canvas-store";
import { exportCanvasProjects, importCanvasProjectsFromZip } from "./utils/canvas-export";

type CanvasWorkspaceProps = {
  active?: boolean;
  onConfigureApiKey: () => void;
  showToast: (message: string, type: "success" | "error" | "info") => void;
  showPromptGallery?: boolean;
};

type SortMode = "updated" | "created" | "name";

/** 渲染无限画布项目列表或当前画布编辑器。
 * @param props 画布配置、API Key 配置回调及提示消息回调。
 * @returns 画布工作区界面。
 */
export function CanvasWorkspace({ active = true, onConfigureApiKey, showToast, showPromptGallery }: CanvasWorkspaceProps) {
  const { locale, t } = useI18n();
  const hydrated = useCanvasStore((state) => state.hydrated);
  const hydrationFailed = useCanvasStore((state) => state.hydrationFailed);
  const snapshotRevision = useCanvasStore((state) => state.snapshotRevision);
  const persistenceError = useCanvasStore((state) => state.persistenceError);
  const retrySave = useCanvasStore((state) => state.retrySave);
  const projects = useCanvasStore((state) => state.projects);
  const createProject = useCanvasStore((state) => state.createProject);
  const renameProject = useCanvasStore((state) => state.renameProject);
  const deleteProjects = useCanvasStore((state) => state.deleteProjects);
  const importProject = useCanvasStore((state) => state.importProject);

  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const [deleteIds, setDeleteIds] = useState<string[]>([]);
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [sortMode, setSortMode] = useState<SortMode>("updated");
  const [mounted, setMounted] = useState(false);
  const importInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const id = requestAnimationFrame(() => setMounted(true));
    return () => cancelAnimationFrame(id);
  }, []);

  const sortedProjects = useMemo(() => {
    const list = [...projects];
    if (sortMode === "name") list.sort((a, b) => a.title.localeCompare(b.title, locale));
    else if (sortMode === "created") list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    else list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return list;
  }, [projects, sortMode, locale]);

  if (activeProjectId && projects.some(project => project.id === activeProjectId)) {
    return (
      <div className="relative h-full min-h-[70vh] w-full overflow-hidden rounded-2xl border border-border bg-card">
        <CanvasEditor key={`${activeProjectId}:${snapshotRevision}`} projectId={activeProjectId} active={active} onBack={() => setActiveProjectId(null)} onRequireApiKey={onConfigureApiKey} showToast={showToast} showPromptGallery={showPromptGallery} />
      </div>
    );
  }

  /** 导入本地画布归档，输入 ZIP 文件，返回导入结果并通知用户。 */
  const handleImport = async (file: File) => {
    try {
      const imported = await importCanvasProjectsFromZip(file);
      imported.forEach((project) => importProject(project));
      showToast(t('canvas.projects.imported', { count: imported.length }), "success");
    } catch {
      showToast(t('canvas.projects.importFailed'), "error");
    }
  };

  /** 下载选定画布，输入项目列表，返回导出完成状态并显示失败原因。 */
  async function handleExport(items: CanvasProject[]) {
    try { await exportCanvasProjects(items, items.length === 1 ? items[0].title : t('canvas.projects.title')); }
    catch (error) { showToast(t('canvas.projects.exportFailed', { error: error instanceof Error ? error.message : String(error) }), 'error'); }
  }

  const selected = sortedProjects.filter(project => selectedIds.includes(project.id));
  const ready = mounted && hydrated && !hydrationFailed;
  const sortOptions = (['updated', 'created', 'name'] as const).map(value => ({ value, label: t(`canvas.projects.${value}`) }));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">{t('canvas.projects.title')}</h2>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {projects.length > 0 && (
            <Select<SortMode> value={sortMode} onValueChange={setSortMode} options={sortOptions} size="sm" contentClassName="min-w-32" />
          )}
          <input ref={importInputRef} type="file" accept=".zip" hidden onChange={(event) => { const file = event.target.files?.[0]; if (file) void handleImport(file); event.target.value = ""; }} />
          <Button variant="outline" size="sm" disabled={!ready} onClick={() => importInputRef.current?.click()}>
            <Upload className="size-4" />
            {t('canvas.projects.import')}
          </Button>
          <Button size="sm" disabled={!ready} onClick={() => setActiveProjectId(createProject(t('canvas.projects.untitled')))}>
            <Plus className="size-4" />
            {t('canvas.projects.create')}
          </Button>
        </div>
      </div>

      {persistenceError && <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-destructive/30 p-3 text-sm text-destructive">
        {t('canvas.saveFailed')}<Button size="sm" variant="outline" onClick={retrySave}>{t('common.retry')}</Button>
      </div>}
      {projects.length > 0 && <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" aria-pressed={selecting} onClick={() => { setSelecting(!selecting); setSelectedIds([]); }}>
          <ListChecks className="size-4" />{selecting ? t('common.cancel') : t('canvas.projects.select')}
        </Button>
        {selecting && <>
          <Button variant="outline" size="sm" onClick={() => setSelectedIds(selected.length === projects.length ? [] : projects.map(project => project.id))}>
            {t(selected.length === projects.length ? 'canvas.projects.deselectAll' : 'canvas.projects.selectAll')}
          </Button>
          <span className="text-sm text-muted-foreground">{t('canvas.projects.selected', { count: selected.length })}</span>
          <Button variant="outline" size="sm" disabled={!selected.length} onClick={() => void handleExport(selected)}>{t('canvas.projects.export')}</Button>
          <Button variant="destructive" size="sm" disabled={!selected.length} onClick={() => setDeleteIds(selected.map(project => project.id))}>{t('canvas.projects.delete')}</Button>
        </>}
      </div>}

      {hydrationFailed ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-destructive/30 p-3 text-sm text-destructive">
          {t('canvas.projects.loadFailed')}<Button variant="outline" size="sm" onClick={() => void useCanvasStore.persist.rehydrate()}>{t('common.retry')}</Button>
        </div>
      ) : !ready ? (
        <div className="grid place-items-center rounded-2xl border border-dashed border-border py-16 text-sm text-muted-foreground">{t('canvas.projects.loading')}</div>
      ) : projects.length === 0 ? (
        <button
          type="button"
          onClick={() => setActiveProjectId(createProject(t('canvas.projects.untitled')))}
          className="flex w-full flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-border py-16 text-sm text-muted-foreground transition-colors hover:border-primary/50 hover:text-foreground"
        >
          <Layers className="size-8" />
          {t('canvas.projects.empty')}
        </button>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {sortedProjects.map((project) => (
            <div key={project.id} className="flex min-w-0 flex-col gap-2 rounded-2xl border border-border bg-card p-3 shadow-sm transition-colors hover:border-primary/40">
              {selecting && <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" className="size-4 accent-primary" checked={selectedIds.includes(project.id)} onChange={event => setSelectedIds(event.target.checked ? [...selectedIds, project.id] : selectedIds.filter(id => id !== project.id))} />
                <span className="truncate">{project.title}</span>
              </label>}
              <button type="button" className="block w-full" aria-label={t('canvas.projects.open')} onClick={() => setActiveProjectId(project.id)}>
                <CanvasThumbnail nodes={project.nodes} />
              </button>

              {editingId === project.id ? (
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    renameProject(project.id, editingTitle);
                    setEditingId(null);
                  }}
                >
                  <Input autoFocus value={editingTitle} onChange={(event) => setEditingTitle(event.target.value)} onBlur={() => { renameProject(project.id, editingTitle); setEditingId(null); }} />
                </form>
              ) : (
                <button type="button" className="w-full rounded-md text-left transition-colors hover:text-primary" title={t('canvas.projects.rename')} onClick={() => { setEditingId(project.id); setEditingTitle(project.title); }}>
                  <span className="line-clamp-1 font-medium">{project.title}</span>
                </button>
              )}

              <p className="text-xs text-muted-foreground">
                {t('canvas.projects.nodes', { count: project.nodes.length })} · {new Date(project.updatedAt).toLocaleString(locale, { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })}
              </p>
              <div className="flex items-center gap-1">
                <Button variant="secondary" size="sm" className="flex-1" onClick={() => setActiveProjectId(project.id)}>
                  <FolderOpen className="size-4" />
                  {t('canvas.projects.open')}
                </Button>
                <Button variant="ghost" size="icon-sm" aria-label={t('canvas.projects.export')} onClick={() => void handleExport([project])}>
                  <Download className="size-4" />
                </Button>
                <Button variant="ghost" size="icon-sm" aria-label={t('canvas.projects.delete')} onClick={() => setDeleteIds([project.id])}>
                  <Trash2 className="size-4" />
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      <Dialog open={Boolean(deleteIds.length)} onOpenChange={(open) => !open && setDeleteIds([])}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{t('canvas.projects.deleteTitle')}</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">{t('canvas.projects.deleteConfirm', { count: deleteIds.length })}</p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteIds([])}>
              {t('common.cancel')}
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                deleteProjects(deleteIds);
                setSelectedIds(previous => previous.filter(id => !deleteIds.includes(id)));
                setDeleteIds([]);
              }}
            >
              {t('canvas.projects.delete')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
