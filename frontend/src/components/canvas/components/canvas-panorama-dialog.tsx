'use client';

import { useEffect, useRef, useState } from 'react';
import { useI18n } from '@/components/LanguageProvider';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';

type PanoramaControls = { move: (yaw: number, pitch: number) => void; zoom: (delta: number) => void; reset: () => void; capture: () => string };

/** 预览等距柱状全景图，输入图像地址、关闭与截取回调，返回支持指针、触控和键盘的对话框。 */
export function CanvasPanoramaDialog({ source, onClose, onCapture }: { source: string; onClose: () => void; onCapture: (image: string) => Promise<void> }) {
  const { t } = useI18n();
  const container = useRef<HTMLDivElement>(null);
  const controls = useRef<PanoramaControls | null>(null);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [captureFailed, setCaptureFailed] = useState(false);
  const [capturing, setCapturing] = useState(false);

  /** 将当前视角保存为新节点，无输入，返回保存完成状态。 */
  async function captureView() {
    if (!controls.current || capturing) return;
    setCapturing(true);
    setCaptureFailed(false);
    try { await onCapture(controls.current.capture()); }
    catch { setCaptureFailed(true); }
    finally { setCapturing(false); }
  }

  useEffect(() => {
    const target = container.current;
    if (!target) return;
    let disposed = false;
    let release: (() => void) | undefined;
    void import('three').then(async ({ WebGLRenderer, Scene, PerspectiveCamera, SphereGeometry, MeshBasicMaterial, Mesh, TextureLoader, SRGBColorSpace }) => {
      const texture = await new TextureLoader().loadAsync(source);
      if (disposed) { texture.dispose(); return; }
      let renderer: InstanceType<typeof WebGLRenderer>;
      try { renderer = new WebGLRenderer({ antialias: true }); }
      catch (error) { texture.dispose(); throw error; }

      const scene = new Scene();
      const camera = new PerspectiveCamera(75, 1, 0.1, 200);
      const geometry = new SphereGeometry(50, 48, 32);
      geometry.scale(-1, 1, 1);
      texture.colorSpace = SRGBColorSpace;
      const material = new MeshBasicMaterial({ map: texture });
      scene.add(new Mesh(geometry, material));
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.domElement.className = 'block h-full w-full';
      target.appendChild(renderer.domElement);
      let yaw = 0;
      let pitch = 0;

      /** 按当前视角渲染一帧，无输入，无返回值。 */
      const draw = () => {
        camera.rotation.set(pitch, yaw, 0, 'YXZ');
        camera.updateProjectionMatrix();
        renderer.render(scene, camera);
      };

      /** 在窗口尺寸变化时更新视野和画布像素，无输入，无返回值。 */
      const resize = () => {
        const width = target.clientWidth;
        const height = target.clientHeight;
        if (!width || !height) return;
        camera.aspect = width / height;
        renderer.setSize(width, height, false);
        draw();
      };

      const observer = new ResizeObserver(resize);
      observer.observe(target);
      controls.current = {
        /** 更新偏航和俯仰，输入弧度增量，无返回值。 */
        move(dx, dy) {
          yaw = (yaw + dx) % (2 * Math.PI);
          pitch = Math.max(-1.55, Math.min(1.55, pitch + dy));
          draw();
        },
        /** 调整视角范围，输入视野角增量，无返回值。 */
        zoom(delta) {
          camera.fov = Math.max(25, Math.min(100, camera.fov + delta));
          draw();
        },
        /** 恢复初始取景，无输入，无返回值。 */
        reset() {
          yaw = 0;
          pitch = 0;
          camera.fov = 75;
          draw();
        },
        /** 获取当前视角图像，无输入，返回 PNG 数据地址。 */
        capture() {
          draw();
          return renderer.domElement.toDataURL('image/png');
        },
      };
      /** 关闭预览时释放显存和观察器，无输入，无返回值。 */
      release = () => {
        controls.current = null;
        observer.disconnect();
        geometry.dispose();
        material.dispose();
        texture.dispose();
        renderer.dispose();
        renderer.forceContextLoss();
        renderer.domElement.remove();
      };
      resize();
      setStatus('ready');
    }).catch(() => { if (!disposed) { release?.(); setStatus('error'); } });
    return () => { disposed = true; release?.(); };
  }, [source]);

  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent className="w-[calc(100%-1.5rem)] sm:max-w-4xl">
      <DialogHeader><DialogTitle>{t('canvas.panorama.title')}</DialogTitle></DialogHeader>
      <p className="text-sm text-muted-foreground">{t('canvas.panorama.help')}</p>
      <div
        ref={container}
        className="relative h-[min(52dvh,30rem)] min-h-40 touch-none overflow-hidden rounded-md border border-border bg-muted cursor-grab active:cursor-grabbing"
        tabIndex={0}
        aria-label={t('canvas.panorama.title')}
        onPointerDown={event => {
          if (!controls.current || event.button !== 0 || drag.current) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
        }}
        onPointerMove={event => {
          const pointer = drag.current;
          if (!pointer || pointer.id !== event.pointerId) return;
          controls.current?.move((event.clientX - pointer.x) * 0.005, (event.clientY - pointer.y) * 0.005);
          drag.current = { id: pointer.id, x: event.clientX, y: event.clientY };
        }}
        onLostPointerCapture={event => { if (drag.current?.id === event.pointerId) drag.current = null; }}
        onKeyDown={event => {
          const directions: Record<string, [number, number]> = { ArrowLeft: [0.15, 0], ArrowRight: [-0.15, 0], ArrowUp: [0, 0.15], ArrowDown: [0, -0.15] };
          const direction = directions[event.key];
          if (!direction || !controls.current) return;
          event.preventDefault();
          event.stopPropagation();
          controls.current.move(...direction);
        }}
      >
        {status !== 'ready' && <div role="status" className="absolute inset-0 grid place-items-center p-3 text-center text-sm text-muted-foreground">{t(status === 'loading' ? 'common.loading' : 'canvas.panorama.failed')}</div>}
      </div>
      {captureFailed && <p role="alert" className="text-sm text-destructive">{t('canvas.panorama.captureFailed')}</p>}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={status !== 'ready'} onClick={() => controls.current?.zoom(-10)}>{t('canvas.panorama.zoomIn')}</Button>
        <Button size="sm" variant="outline" disabled={status !== 'ready'} onClick={() => controls.current?.zoom(10)}>{t('canvas.panorama.zoomOut')}</Button>
        <Button size="sm" variant="outline" disabled={status !== 'ready'} onClick={() => controls.current?.reset()}>{t('canvas.panorama.reset')}</Button>
        <Button size="sm" disabled={status !== 'ready' || capturing} onClick={() => void captureView()}>{t(capturing ? 'common.loading' : 'canvas.panorama.capture')}</Button>
      </div>
    </DialogContent>
  </Dialog>;
}
