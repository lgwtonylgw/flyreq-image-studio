"use client";

import { Box, CircleDot, Copy, FolderClosed, FolderOpen, HelpCircle, Music, Video, Grid2x2, Image as ImageIcon, Info, LayoutDashboard, LibraryBig, Redo2, Settings2, Square, Trash2, Type, Undo2 } from "lucide-react";

import { useI18n } from "@/components/LanguageProvider";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/toggle-group";
import { Switch } from "@/components/ui/switch";
import type { CanvasBackgroundMode } from "../lib/canvas-theme";
import { CanvasTooltip } from "./canvas-ui";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Puzzle } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";

type CanvasToolbarProps = {
  pluginNodes: { type: string; title: string; add: () => void }[];
  onAddDirector: () => void;
  onGenerateAudio: () => void;
  onGenerateVideo: () => void;
  onImportAssets: () => void;
  onAddVideo: () => void;
  onAddAudio: () => void;
  onGroup: () => void;
  onUngroup: () => void;
  canUngroup: boolean;
  onShortcuts: () => void;
  onInspect: () => void;
  onDuplicate: () => void;
  selectedCount: number;
  canUndo: boolean;
  canRedo: boolean;
  backgroundMode: CanvasBackgroundMode;
  showImageInfo: boolean;
  showPromptGallery?: boolean;
  onAddImage: () => void;
  onAddText: () => void;
  onAddAnnotation: () => void;
  onAddConfig: () => void;
  onImportPromptGallery: () => void;
  onOpenTemplate: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onDelete: () => void;
  onBackgroundModeChange: (mode: CanvasBackgroundMode) => void;
  onShowImageInfoChange: (value: boolean) => void;
};

/** 渲染响应式画布工具栏，输入操作回调及可用状态，返回主题自适应的操作入口。 */
export function CanvasToolbar({
  pluginNodes,
  onAddDirector,
  onGenerateAudio,
  onGenerateVideo, onImportAssets,
  onAddVideo, onAddAudio, onGroup, onUngroup, canUngroup, onShortcuts, onInspect, onDuplicate,
  selectedCount,
  canUndo,
  canRedo,
  backgroundMode,
  showImageInfo,
  showPromptGallery = true,
  onAddImage,
  onAddText,
  onAddAnnotation,
  onAddConfig,
  onImportPromptGallery,
  onOpenTemplate,
  onUndo,
  onRedo,
  onDelete,
  onBackgroundModeChange,
  onShowImageInfoChange,
}: CanvasToolbarProps) {
  const { t } = useI18n();
  return (
    <div
      data-canvas-no-zoom
      className="absolute top-14 sm:top-16 left-1/2 z-50 flex max-w-[calc(100%-1rem)] -translate-x-1/2 flex-wrap justify-center items-center gap-1 rounded-2xl border border-border bg-card/95 px-2 py-1.5 shadow-lg backdrop-blur"
      onPointerDown={(event) => event.stopPropagation()}
    >
      <CanvasTooltip label={t("canvas.addImage")}>
        <Button variant="ghost" size="icon-sm" onClick={onAddImage} aria-label={t("canvas.addImage")}>
          <ImageIcon className="size-4" />
        </Button>
      </CanvasTooltip>
      <CanvasTooltip label={t("canvas.addText")}>
        <Button variant="ghost" size="icon-sm" onClick={onAddText} aria-label={t("canvas.addText")}>
          <Type className="size-4" />
        </Button>
      </CanvasTooltip>
      <CanvasTooltip label={t("canvas.addAnnotation")}>
        <Button variant="ghost" size="icon-sm" onClick={onAddAnnotation} aria-label={t("canvas.addAnnotation")}>
          <Square className="size-4" />
        </Button>
      </CanvasTooltip>
      <CanvasTooltip label={t("canvas.addConfig")}>
        <Button variant="ghost" size="icon-sm" onClick={onAddConfig} aria-label={t("canvas.addConfig")}>
          <Settings2 className="size-4" />
        </Button>
      </CanvasTooltip>
      <CanvasTooltip label={t('canvas.addVideo')}><Button variant="ghost" size="icon-sm" onClick={onAddVideo} aria-label={t('canvas.addVideo')}><Video className="size-4" /></Button></CanvasTooltip>
      <CanvasTooltip label={t('director.title')}><Button variant="ghost" size="icon-sm" onClick={onAddDirector} aria-label={t('director.title')}><Box className="size-4" /></Button></CanvasTooltip>
      {!!pluginNodes.length && <DropdownMenu>
        <DropdownMenuTrigger className={buttonVariants({ variant: 'ghost', size: 'icon-sm' })} aria-label={t('plugin.addNode')}><Puzzle className="size-4" /></DropdownMenuTrigger>
        <DropdownMenuContent>{pluginNodes.map(node => <DropdownMenuItem key={node.type} onClick={node.add}>{node.title}</DropdownMenuItem>)}</DropdownMenuContent>
      </DropdownMenu>}
      <CanvasTooltip label={t('video.generate')}><Button variant="ghost" size="icon-sm" onClick={onGenerateVideo} aria-label={t('video.generate')}><Video className="size-4 text-primary" /></Button></CanvasTooltip>
      <CanvasTooltip label={t('assetPicker.importAllTitle')}><Button variant="ghost" size="icon-sm" onClick={onImportAssets} aria-label={t('assetPicker.importAllTitle')}><LibraryBig className="size-4" /></Button></CanvasTooltip>
      <CanvasTooltip label={t('canvas.addAudio')}><Button variant="ghost" size="icon-sm" onClick={onAddAudio} aria-label={t('canvas.addAudio')}><Music className="size-4" /></Button></CanvasTooltip>
      <CanvasTooltip label={t('canvas.generateAudio')}><Button variant="ghost" size="icon-sm" onClick={onGenerateAudio} aria-label={t('canvas.generateAudio')}><Music className="size-4 text-primary" /></Button></CanvasTooltip>
      <CanvasTooltip label={t('canvas.group')}><Button variant="ghost" size="icon-sm" disabled={selectedCount < 2} onClick={onGroup} aria-label={t('canvas.group')}><FolderClosed className="size-4" /></Button></CanvasTooltip>
      <CanvasTooltip label={t('canvas.ungroup')}><Button variant="ghost" size="icon-sm" disabled={!canUngroup} onClick={onUngroup} aria-label={t('canvas.ungroup')}><FolderOpen className="size-4" /></Button></CanvasTooltip>
      <CanvasTooltip label={t('canvas.duplicate')}><Button variant="ghost" size="icon-sm" disabled={!selectedCount} onClick={onDuplicate} aria-label={t('canvas.duplicate')}><Copy className="size-4" /></Button></CanvasTooltip>
      <CanvasTooltip label={t('canvas.inspect')}><Button variant="ghost" size="icon-sm" disabled={!selectedCount} onClick={onInspect} aria-label={t('canvas.inspect')}><Info className="size-4" /></Button></CanvasTooltip>
      <CanvasTooltip label={t('canvas.shortcuts')}><Button variant="ghost" size="icon-sm" onClick={onShortcuts} aria-label={t('canvas.shortcuts')}><HelpCircle className="size-4" /></Button></CanvasTooltip>
      {showPromptGallery && (
        <CanvasTooltip label={t("canvas.importPrompts")}>
          <Button variant="ghost" size="icon-sm" onClick={onImportPromptGallery} aria-label={t("canvas.importPrompts")}>
            <LibraryBig className="size-4" />
          </Button>
        </CanvasTooltip>
      )}
      <CanvasTooltip label={t("canvas.templates")}>
        <Button variant="ghost" size="icon-sm" onClick={onOpenTemplate} aria-label={t("canvas.templates")}>
          <LayoutDashboard className="size-4" />
        </Button>
      </CanvasTooltip>

      <div className="mx-1 h-5 w-px bg-border" />

      <CanvasTooltip label={t("canvas.undo")}>
        <Button variant="ghost" size="icon-sm" disabled={!canUndo} onClick={onUndo} aria-label={t("canvas.undo")}>
          <Undo2 className="size-4" />
        </Button>
      </CanvasTooltip>
      <CanvasTooltip label={t("canvas.redo")}>
        <Button variant="ghost" size="icon-sm" disabled={!canRedo} onClick={onRedo} aria-label={t("canvas.redo")}>
          <Redo2 className="size-4" />
        </Button>
      </CanvasTooltip>

      <div className="mx-1 h-5 w-px bg-border" />

      <Segmented
        value={backgroundMode}
        onChange={onBackgroundModeChange}
        options={[
          { value: "lines", icon: <Grid2x2 />, title: t("canvas.grid") },
          { value: "dots", icon: <CircleDot />, title: t("canvas.dots") },
          { value: "blank", icon: <Square />, title: t("canvas.blank") },
        ]}
      />

      <CanvasTooltip label={t("canvas.imageInfo")}>
        <label className="ml-1 flex items-center gap-1 rounded-md px-1.5 py-1 text-xs text-muted-foreground">
          <Info className="size-3.5" />
          <Switch checked={showImageInfo} onCheckedChange={onShowImageInfoChange} />
        </label>
      </CanvasTooltip>

      {selectedCount > 0 && (
        <>
          <div className="mx-1 h-5 w-px bg-border" />
          <CanvasTooltip label={t("canvas.deleteSelected")}>
            <Button variant="destructive" size="icon-sm" onClick={onDelete} aria-label={t("canvas.deleteSelected")}>
              <Trash2 className="size-4" />
            </Button>
          </CanvasTooltip>
        </>
      )}
    </div>
  );
}
