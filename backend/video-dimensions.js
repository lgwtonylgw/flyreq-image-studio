/**
 * 将 H3 模型的旧版宽屏尺寸转换为模型对齐后的画布尺寸。
 * @param {string} model 实际请求的模型名称。
 * @param {string} size 原始视频尺寸。
 * @returns {string} 可提交的尺寸，兼容旧任务保存的横屏与竖屏尺寸。
 */
function normalizeH3VideoSize(model, size) {
  if (!/^minimax-h3(?:-|$)/i.test(model)) return size;
  if (size === '1366x768') return '1344x768';
  if (size === '768x1366') return '768x1344';
  return size;
}

module.exports = { normalizeH3VideoSize };
