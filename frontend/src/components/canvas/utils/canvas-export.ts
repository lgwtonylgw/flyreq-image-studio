import { createZip, readZip } from "../lib/zip";
import { saveAs } from "../lib/file-save";
import { getImageBlob, setImageBlob } from "../lib/image-storage";
import type { CanvasExportAsset, CanvasExportFile } from "../export-types";
import type { CanvasProject } from "../stores/use-canvas-store";
import { nanoid } from 'nanoid';

/** 打包画布及全部引用媒体，输入项目集合，返回可导入的 ZIP 文件。 */
export async function createCanvasArchive(projects: CanvasProject[]): Promise<Blob> {
  const zipFiles: { name: string; data: BlobPart }[] = [];
  const exportedProjects = await Promise.all(
    projects.map(async (project) => {
      const files: CanvasExportAsset[] = [];
      await Promise.all(
        collectStorageKeys(project).map(async (storageKey) => {
          const blob = await getImageBlob(storageKey);
          if (!blob) throw new Error(`Missing canvas media: ${storageKey}`);
          const path = `projects/${project.id}/files/${safeFileName(storageKey)}.${fileExtension(blob.type, storageKey)}`;
          files.push({ storageKey, path, mimeType: blob.type || "application/octet-stream", bytes: blob.size });
          zipFiles.push({ name: path, data: blob });
        }),
      );
      return { project, files };
    }),
  );

  const data: CanvasExportFile = { app: "flyreq-image-canvas", version: 3, exportedAt: new Date().toISOString(), projects: exportedProjects };
  const zip = await createZip([{ name: "projects.json", data: JSON.stringify(data, null, 2) }, ...zipFiles]);
  return zip;
}

/** 下载画布 ZIP，输入项目与文件名，返回打包及浏览器下载的完成状态。 */
export async function exportCanvasProjects(projects: CanvasProject[], fileName = 'Canvas') {
  saveAs(await createCanvasArchive(projects), `${safeFileName(fileName)}.zip`);
}

/** 从导出 zip 还原图片 blob 到 IndexedDB，并返回可供 importProject 的项目列表。 */
export async function importCanvasProjectsFromZip(file: Blob): Promise<Partial<CanvasProject>[]> {
  const zip = await readZip(file);
  const projectFile = zip.get("projects.json");
  if (!projectFile) throw new Error("缺少 projects.json");
  const data = JSON.parse(await projectFile.text()) as CanvasExportFile;
  if (!['flyreq-image-canvas', 'infinite-canvas'].includes(data.app) || !Array.isArray(data.projects)) throw new Error('Invalid canvas archive');
  const keys = new Map<string, string>();
  // 先验证全部项目及文件，再写入新命名空间，避免损坏归档覆盖其他项目媒体。
  for (const entry of data.projects) {
    if (!entry.project || !Array.isArray(entry.project.nodes) || !Array.isArray(entry.project.connections)) throw new Error('Invalid canvas project');
    for (const item of entry.files || []) {
      if (!zip.has(item.path) || !/^(image|media):/.test(item.storageKey)) throw new Error(`Missing canvas media: ${item.path}`);
      keys.set(item.storageKey, `${item.storageKey.split(':')[0]}:${nanoid()}`);
    }
    const available = new Set((entry.files || []).map(item => item.storageKey));
    if (collectStorageKeys(entry.project).some(key => !available.has(key))) throw new Error('Missing canvas media');
  }
  await Promise.all(
    (data.projects || []).flatMap((entry) =>
      (entry.files || []).map(async (item) => {
        const blob = zip.get(item.path);
        if (!blob) return;
        const typedBlob = item.mimeType ? new Blob([blob], { type: item.mimeType }) : blob;
        await setImageBlob(keys.get(item.storageKey)!, typedBlob);
      }),
    ),
  );

  return data.projects.map(entry => ({ ...entry.project, nodes: entry.project.nodes.map(node => ({ ...node, metadata: node.metadata ? { ...node.metadata, storageKey: keys.get(node.metadata.storageKey || '') || node.metadata.storageKey, content: node.metadata.content?.startsWith('blob:') ? '' : node.metadata.content } : undefined })) }));
}

/** 递归收集资源键，输入项目数据，返回唯一资源键数组。 */
function collectStorageKeys(value: unknown, keys = new Set<string>()) {
  if (!value || typeof value !== "object") return [...keys];
  if ("storageKey" in value && typeof value.storageKey === "string" && /^(image|media):/.test(value.storageKey)) keys.add(value.storageKey);
  Object.values(value).forEach((item) => (Array.isArray(item) ? item.forEach((child) => collectStorageKeys(child, keys)) : collectStorageKeys(item, keys)));
  return [...keys];
}

/** 转义文件名中的系统保留字符，输入名称，返回可下载名称。 */
function safeFileName(value: string) {
  return value.replace(/[\\/:*?"<>|]/g, "_");
}

/** 推导归档文件后缀，输入类型与存储键，返回扩展名。 */
function fileExtension(mimeType: string, storageKey: string) {
  if (mimeType.includes("png")) return "png";
  if (mimeType.includes("jpeg")) return "jpg";
  if (mimeType.includes("webp")) return "webp";
  if (mimeType.includes("gif")) return "gif";
  return storageKey.startsWith("image:") ? "png" : "bin";
}
