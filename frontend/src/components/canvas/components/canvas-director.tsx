'use client';

import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Camera, PersonStanding, Box, CircleDot, Video } from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useI18n } from '@/components/LanguageProvider';
import { nanoid } from 'nanoid';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

type Point = { x: number; y: number; z: number };
type ObjectKind = 'actor' | 'prop' | 'camera';
type SceneObject = Point & { id: string; kind: ObjectKind; title: string; color: string; angle: number; destination?: Point };
export type DirectorScene = { objects: SceneObject[]; duration: number; targetId?: string };
type SceneView = { renderer: THREE.WebGLRenderer; world: THREE.Scene; view: THREE.PerspectiveCamera; controls: OrbitControls; shot: THREE.PerspectiveCamera; content: THREE.Group };
const center: Point = { x: 0, y: 0, z: 0 };
const icons = { actor: PersonStanding, prop: Box, camera: Camera };

/** 创建独立的导演台场景，无参数，返回可写入画布节点的初始数据。 */
export function createDirectorScene(): DirectorScene {
  return { objects: [], duration: 4 };
}

/** 移除一批场景对象，输入场景容器，释放对应几何体与材质，无返回值。 */
function disposeContent(content: THREE.Group) {
  content.traverse(object => {
    if (!(object instanceof THREE.Mesh)) return;
    object.geometry.dispose();
    for (const material of [object.material].flat()) material.dispose();
  });
  content.clear();
}

/** 构造对象的舞台模型，输入类型与颜色，返回人物、道具或机位的可视几何体。 */
function objectMesh(item: SceneObject): THREE.Group {
  const group = new THREE.Group();
  const material = new THREE.MeshStandardMaterial({ color: item.color });
  /** 构造一个部件，输入几何体与高度，向对象组添加部件。 */
  function add(geometry: THREE.BufferGeometry, height: number) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.y = height;
    group.add(mesh);
  }
  if (item.kind === 'actor') {
    add(new THREE.SphereGeometry(0.21, 16, 12), 1.65);
    add(new THREE.CapsuleGeometry(0.26, 0.61, 4, 12), 0.97);
    for (const x of [-0.15, 0.15]) {
      const leg = new THREE.Mesh(new THREE.CapsuleGeometry(0.1, 0.44, 4, 8), material);
      leg.position.set(x, 0.35, 0);
      group.add(leg);
    }
    const face = new THREE.Mesh(new THREE.SphereGeometry(0.075, 10, 8), material);
    face.position.set(0, 1.65, 0.20);
    group.add(face);
  } else if (item.kind === 'camera') {
    add(new THREE.BoxGeometry(0.50, 0.32, 0.34), 0);
    const lens = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.19, 0.28, 12), material);
    lens.position.z = 0.25;
    lens.rotation.x = Math.PI / 2;
    group.add(lens);
  } else add(new THREE.BoxGeometry(0.9, 0.9, 0.9), 0.45);
  return group;
}

/** 提供可保存的 3D 导演台，输入场景、保存与媒体插入回调，返回场景编辑对话框。 */
export default function CanvasDirector({ initial, onSave, onClose, onMedia }: {
  initial?: DirectorScene;
  onSave: (scene: DirectorScene) => void;
  onClose: () => void;
  onMedia: (blob: Blob, kind: 'image' | 'video') => Promise<void>;
}) {
  const { t } = useI18n();
  const [scene, setScene] = useState(initial || createDirectorScene);
  const [selected, setSelected] = useState('');
  const [cameraId, setCameraId] = useState('');
  const [failed, setFailed] = useState(false);
  const [mediaError, setMediaError] = useState(false);
  const [recording, setRecording] = useState(false);
  const [savingMedia, setSavingMedia] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [ringCount, setRingCount] = useState(4);
  const [ringRadius, setRingRadius] = useState(6);
  const preview = useRef<HTMLDivElement>(null);
  const engine = useRef<SceneView | null>(null);
  const start = useRef<number | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const activeRecording = useRef<MediaStream | null>(null);
  const current = scene.objects.find(item => item.id === selected);

  const draw = useEffectEvent((time: number) => {
    const view = engine.current;
    if (!view) return;
    const progress = start.current === null ? 0 : Math.min(1, (time - start.current) / (scene.duration * 1000));
    for (const object of scene.objects) {
      const mesh = view.content.getObjectByName(object.id);
      if (!mesh) continue;
      mesh.position.set(object.x, object.y, object.z);
      mesh.rotation.y = THREE.MathUtils.degToRad(object.angle);
      if (object.destination) {
        mesh.position.x += (object.destination.x - object.x) * progress;
        mesh.position.y += (object.destination.y - object.y) * progress;
        mesh.position.z += (object.destination.z - object.z) * progress;
        if (progress > 0 && object.kind === 'actor') mesh.rotation.y = Math.atan2(object.destination.x - object.x, object.destination.z - object.z);
      }
      mesh.visible = object.id !== cameraId;
    }
    const camera = scene.objects.find(item => item.id === cameraId && item.kind === 'camera');
    const cameraObject = camera ? view.content.getObjectByName(camera.id) : undefined;
    if (cameraObject) {
      view.shot.position.copy(cameraObject.position);
      const target = scene.targetId ? view.content.getObjectByName(scene.targetId) : undefined;
      if (target && target !== cameraObject) view.shot.lookAt(target.position.x, target.position.y + 0.9, target.position.z);
      else {
        const heading = cameraObject.rotation.y;
        view.shot.lookAt(view.shot.position.x + Math.sin(heading), view.shot.position.y - 0.1, view.shot.position.z + Math.cos(heading));
      }
    }
    view.controls.enabled = !cameraObject;
    view.controls.update();
    view.renderer.render(view.world, cameraObject ? view.shot : view.view);
    if (progress === 1 && playing) setPlaying(false);
  });

  useEffect(() => {
    const target = preview.current;
    if (!target) return;
    let frame = 0;
    let renderer: THREE.WebGLRenderer;
    try { renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true }); }
    catch {
      frame = requestAnimationFrame(() => setFailed(true));
      return () => cancelAnimationFrame(frame);
    }
    renderer.domElement.className = 'block size-full touch-none';
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    target.append(renderer.domElement);
    const world = new THREE.Scene();
    world.background = new THREE.Color('#252733');
    world.add(new THREE.HemisphereLight(0xe8f4ff, 0x606277, 2.1), new THREE.GridHelper(60, 60, '#9598ae', '#4b4e63'));
    const sun = new THREE.DirectionalLight(0xffedd6, 2);
    sun.position.set(8, 12, 6);
    world.add(sun);
    const content = new THREE.Group();
    world.add(content);
    const view = new THREE.PerspectiveCamera(50, 1, 0.04, 150);
    const shot = new THREE.PerspectiveCamera(55, 1, 0.04, 150);
    view.position.set(7, 6, 9);
    const controls = new OrbitControls(view, renderer.domElement);
    controls.target.y = 0.65;
    controls.enableDamping = true;
    controls.maxDistance = 70;
    engine.current = { renderer, world, view, shot, controls, content };
    const resizeObserver = new ResizeObserver(() => {
      const width = Math.max(1, target.clientWidth);
      const height = Math.max(1, target.clientHeight);
      renderer.setSize(width, height, false);
      for (const camera of [view, shot]) { camera.aspect = width / height; camera.updateProjectionMatrix(); }
    });
    resizeObserver.observe(target);
    /** 更新渲染和播放进度，输入帧时间，无返回值。 */
    function tick(time: number) {
      draw(time);
      frame = requestAnimationFrame(tick);
    }
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      resizeObserver.disconnect();
      if (recorder.current?.state === 'recording') recorder.current.stop();
      activeRecording.current?.getTracks().forEach(track => track.stop());
      disposeContent(content);
      world.traverse(object => { if (object instanceof THREE.GridHelper) object.dispose(); });
      controls.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
      engine.current = null;
    };
  }, []);

  useEffect(() => {
    const view = engine.current;
    if (!view) return;
    disposeContent(view.content);
    for (const item of scene.objects) {
      const group = objectMesh(item);
      group.name = item.id;
      view.content.add(group);
    }
  }, [scene.objects]);

  /** 保存最新场景，输入不可变快照，无返回值。 */
  function update(next: DirectorScene) {
    setScene(next);
    onSave(next);
  }

  /** 新加舞台对象，输入对象类型，返回新选择与场景。 */
  function add(kind: ObjectKind) {
    const id = nanoid();
    const item = { ...center, id, kind, title: t(`director.${kind}`), color: { actor: '#829aff', prop: '#efb36f', camera: '#6bd7a5' }[kind], angle: 0 };
    if (kind === 'camera') Object.assign(item, { x: 0, y: 2, z: -6 });
    update({ ...scene, objects: [...scene.objects, item] });
    setSelected(id);
  }

  /** 修改当前对象，输入属性差量，无返回值。 */
  function edit(patch: Partial<SceneObject>) {
    update({ ...scene, objects: scene.objects.map(item => item.id === selected ? { ...item, ...patch } : item) });
  }

  /** 围绕当前对象铺设等角度机位，无输入，返回保存后的场景。 */
  function addRing() {
    const target = current && current.kind !== 'camera' ? current : center;
    const count = Math.max(2, Math.min(16, Math.round(ringCount)));
    const radius = Math.max(1, Math.min(30, ringRadius));
    const cameras: SceneObject[] = Array.from({ length: count }, (_, index) => {
      const angle = index * 2 * Math.PI / count;
      return { kind: 'camera', id: nanoid(), title: `${t('director.camera')} ${index + 1}`, x: target.x + Math.sin(angle) * radius, y: target.y + 2, z: target.z + Math.cos(angle) * radius, color: '#6bd7a5', angle: THREE.MathUtils.radToDeg(angle) + 180 };
    });
    update({ ...scene, targetId: 'id' in target ? target.id as string : undefined, objects: [...scene.objects, ...cameras] });
  }

  /** 截取视口当前帧，无输入，返回图片节点插入状态。 */
  async function photo() {
    const canvas = engine.current?.renderer.domElement;
    if (!canvas || savingMedia) return;
    setMediaError(false);
    setSavingMedia(true);
    try {
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('Image unavailable');
      await onMedia(blob, 'image');
    } catch { setMediaError(true); }
    finally { setSavingMedia(false); }
  }

  /** 开始或结束视口录制，无输入，返回录制开关和媒体节点。 */
  function toggleRecording() {
    if (recorder.current?.state === 'recording') { recorder.current.stop(); return; }
    const canvas = engine.current?.renderer.domElement;
    if (!canvas) return;
    setMediaError(false);
    try {
      const stream = canvas.captureStream(24);
      activeRecording.current = stream;
      const capture = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      capture.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      capture.onstop = () => {
        stream.getTracks().forEach(track => track.stop());
        activeRecording.current = null;
        recorder.current = null;
        setRecording(false);
        setSavingMedia(true);
        const blob = new Blob(chunks, { type: capture.mimeType || 'video/webm' });
        void onMedia(blob, 'video').catch(() => setMediaError(true)).finally(() => setSavingMedia(false));
      };
      capture.onerror = () => setMediaError(true);
      recorder.current = capture;
      capture.start();
      start.current = performance.now();
      setPlaying(true);
      setRecording(true);
    } catch {
      activeRecording.current?.getTracks().forEach(track => track.stop());
      activeRecording.current = null;
      recorder.current = null;
      setMediaError(true);
    }
  }

  return <Dialog open onOpenChange={open => { if (!open && !recording && !savingMedia) onClose(); }}>
    <DialogContent className="max-h-[94dvh] w-[calc(100%-1rem)] overflow-y-auto sm:max-w-6xl">
      <DialogHeader><DialogTitle>{t('director.title')}</DialogTitle></DialogHeader>
      <div className="grid min-w-0 gap-3 lg:grid-cols-[minmax(0,1fr)_16rem]">
        <div className="min-w-0 space-y-2">
          <div ref={preview} className="relative h-[min(52dvh,34rem)] min-h-44 overflow-hidden rounded-lg border border-border bg-muted">
            {failed && <p className="absolute inset-0 grid place-items-center p-4 text-center text-sm">{t('director.unavailable')}</p>}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select value={cameraId} onChange={event => setCameraId(event.target.value)} aria-label={t('director.view')} className="max-w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm">
              <option value="">{t('director.view')}</option>
              {scene.objects.filter(item => item.kind === 'camera').map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
            </select>
            <Button size="sm" variant="outline" disabled={failed} onClick={() => { start.current = playing ? null : performance.now(); setPlaying(!playing); }}>{t(playing ? 'director.stopPlayback' : 'director.play')}</Button>
            <Button size="sm" variant="outline" onClick={() => void photo()} disabled={failed || savingMedia}><Camera className="size-4" />{t('director.photo')}</Button>
            <Button size="sm" variant={recording ? 'destructive' : 'outline'} onClick={toggleRecording} disabled={failed || savingMedia}><Video className="size-4" />{t(recording ? 'director.stopRecording' : 'director.record')}</Button>
          </div>
          {mediaError && <p className="text-sm text-destructive" role="alert">{t('director.mediaError')}</p>}
        </div>
        <div className="min-w-0 space-y-3">
          <div className="flex flex-wrap gap-1">{(['actor', 'prop', 'camera'] as const).map(kind => {
            const Icon = icons[kind];
            return <Button key={kind} size="sm" variant="outline" onClick={() => add(kind)}><Icon className="size-4" />{t(`director.${kind}`)}</Button>;
          })}</div>
          <select value={selected} onChange={event => setSelected(event.target.value)} aria-label={t('director.objects')} className="w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm">
            <option value="">{t('director.objects')}</option>
            {scene.objects.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
          </select>
          {current && <div className="space-y-2 rounded-md border border-border p-2">
            <Input aria-label={t('director.name')} value={current.title} onChange={event => edit({ title: event.target.value })} maxLength={100} />
            <div className="grid grid-cols-2 gap-1">{(['x', 'y', 'z', 'angle'] as const).map(key => <label key={key} className="text-xs">{key === 'angle' ? t('director.heading') : key.toUpperCase()}<Input type="number" step="0.5" value={current[key]} onChange={event => edit({ [key]: Number(event.target.value) })} /></label>)}</div>
            <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={Boolean(current.destination)} onChange={event => edit({ destination: event.target.checked ? { x: current.x + 3, y: current.y, z: current.z } : undefined })} />{t('director.motion')}</label>
            {current.destination && <div className="grid grid-cols-3 gap-1">{(['x', 'y', 'z'] as const).map(key => <label key={key} className="text-xs">{key.toUpperCase()}<Input type="number" step="0.5" value={current.destination?.[key] ?? 0} onChange={event => edit({ destination: { ...current.destination!, [key]: Number(event.target.value) } })} /></label>)}</div>}
            <Button size="sm" variant="ghost" onClick={() => {
              update({ ...scene, targetId: scene.targetId === selected ? undefined : scene.targetId, objects: scene.objects.filter(item => item.id !== selected) });
              if (cameraId === selected) setCameraId('');
              setSelected('');
            }}>{t('common.delete')}</Button>
          </div>}
          <label className="block text-xs">{t('director.duration')}<Input type="number" min="1" max="30" value={scene.duration} onChange={event => update({ ...scene, duration: Math.max(1, Math.min(30, Number(event.target.value))) })} /></label>
          <div className="grid grid-cols-2 gap-1">
            <label className="text-xs">{t('director.count')}<Input type="number" min="2" max="16" value={ringCount} onChange={event => setRingCount(Number(event.target.value))} /></label>
            <label className="text-xs">{t('director.radius')}<Input type="number" min="1" max="30" value={ringRadius} onChange={event => setRingRadius(Number(event.target.value))} /></label>
          </div>
          <Button size="sm" variant="outline" onClick={addRing}><CircleDot className="size-4" />{t('director.ring')}</Button>
        </div>
      </div>
    </DialogContent>
  </Dialog>;
}
