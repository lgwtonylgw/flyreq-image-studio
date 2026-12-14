'use client';

import { useEffect, useState } from 'react';
import { nanoid } from 'nanoid';
import { FolderPlus, Pencil, Trash2 } from 'lucide-react';
import { useI18n } from '@/components/LanguageProvider';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { LOCAL_STORAGE_KEYS } from '@/lib/storage-contract';

type FolderState = { folders: Array<{ id: string; name: string }>; assignments: Record<string, string> };
const EMPTY_FOLDERS: FolderState = { folders: [], assignments: {} };

/** 读取素材文件夹与成员映射，无输入，返回兼容旧版空目录的状态。 */
function loadFolders(): FolderState {
  try {
    const data = JSON.parse(localStorage.getItem(LOCAL_STORAGE_KEYS.assetFolders) || 'null');
    return data && Array.isArray(data.folders) && data.assignments && typeof data.assignments === 'object' ? data : EMPTY_FOLDERS;
  } catch { return EMPTY_FOLDERS; }
}

/** 管理文件夹及批量移动，输入选择、过滤及提示回调，返回可换行的目录工具栏。 */
export function AssetFolders({ selectedIds, onFilter, onError }: {
  selectedIds: string[];
  onFilter: (ids: Set<string> | null) => void;
  onError: (message: string) => void;
}) {
  const { t } = useI18n();
  const [state, setState] = useState<FolderState>(EMPTY_FOLDERS);
  const [activeId, setActiveId] = useState('all');
  const [edit, setEdit] = useState<'new' | 'rename' | 'delete' | null>(null);
  const [name, setName] = useState('');
  const active = state.folders.find(folder => folder.id === activeId);
  useEffect(() => { const frame = requestAnimationFrame(() => setState(loadFolders())); return () => cancelAnimationFrame(frame); }, []);
  useEffect(() => {
    onFilter(activeId === 'all' ? null : new Set(Object.keys(state.assignments).filter(id => state.assignments[id] === activeId)));
  }, [state, activeId, onFilter]);

  /** 将目录与成员映射整体保存，输入下一状态，返回成功标识且仅在写入成功后更新界面。 */
  function save(next: FolderState): boolean {
    try { localStorage.setItem(LOCAL_STORAGE_KEYS.assetFolders, JSON.stringify(next)); setState(next); return true; }
    catch (error) { onError(error instanceof Error ? error.message : t('canvas.saveFailed')); return false; }
  }

  /** 创建、改名或删除文件夹，输入编辑草稿，返回已持久化的文件夹状态。 */
  function confirmEdit() {
    if (edit === 'delete') {
      if (save({ folders: state.folders.filter(folder => folder.id !== activeId), assignments: Object.fromEntries(Object.entries(state.assignments).filter(([, folder]) => folder !== activeId)) })) { setActiveId('all'); setEdit(null); }
      return;
    }
    if (!name.trim()) return;
    const id = edit === 'new' ? nanoid() : activeId;
    const folders = edit === 'new' ? [...state.folders, { id, name: name.trim() }] : state.folders.map(folder => folder.id === id ? { ...folder, name: name.trim() } : folder);
    if (save({ ...state, folders })) { setActiveId(id); setEdit(null); }
  }

  return <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-border p-2">
    <Select value={activeId} onValueChange={setActiveId} options={[{ value: 'all', label: t('assets.allFolders') }, ...state.folders.map(folder => ({ value: folder.id, label: folder.name }))]} className="w-full sm:w-48" />
    <Button size="icon-sm" variant="outline" aria-label={t('assets.newFolder')} onClick={() => { setName(''); setEdit('new'); }}><FolderPlus className="size-4" /></Button>
    <Button size="icon-sm" variant="outline" disabled={!active} aria-label={t('assets.renameFolder')} onClick={() => { setName(active!.name); setEdit('rename'); }}><Pencil className="size-4" /></Button>
    <Button size="icon-sm" variant="outline" disabled={!active} aria-label={t('assets.deleteFolder')} onClick={() => setEdit('delete')}><Trash2 className="size-4" /></Button>
    {selectedIds.length > 0 && <Select value="" onValueChange={folderId => { const assignments = { ...state.assignments }; for (const id of selectedIds) { if (folderId === 'none') delete assignments[id]; else assignments[id] = folderId; } save({ ...state, assignments }); }} placeholder={t('assets.moveToFolder')} options={[{ value: 'none', label: t('assets.removeFromFolder') }, ...state.folders.map(folder => ({ value: folder.id, label: folder.name }))]} className="w-full sm:w-48" />}
    <Dialog open={Boolean(edit)} onOpenChange={open => { if (!open) setEdit(null); }}>
      <DialogContent><DialogHeader><DialogTitle>{edit === 'delete' ? t('assets.deleteFolder') : edit === 'rename' ? t('assets.renameFolder') : t('assets.newFolder')}</DialogTitle></DialogHeader>
        {edit === 'delete' ? <p className="text-sm text-muted-foreground">{t('assets.deleteFolderDescription')}</p> : <Input value={name} onChange={event => setName(event.target.value)} aria-label={t('assets.folderName')} onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) confirmEdit(); }} />}
        <DialogFooter><Button variant="outline" onClick={() => setEdit(null)}>{t('common.cancel')}</Button><Button onClick={confirmEdit} disabled={edit !== 'delete' && !name.trim()}>{t('common.confirm')}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  </div>;
}
