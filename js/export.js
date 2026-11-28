/**
 * export.js — Pic2Line 导出模块（零依赖）
 *
 * exportCanvas(canvas, filename) -> Promise<boolean>
 *   canvas.toBlob('image/png') -> createObjectURL -> 临时 <a download> click -> revokeObjectURL
 *   成功 true；toBlob 返回 null / 被拦截 / 抛错 都返回 false（由调用方做「长按保存」兜底）。
 *
 * canvasToDataURL(canvas, type, quality) -> string
 */

const DEFAULT_FILENAME = 'pic2line.png'

/**
 * 文件名安全化：只取 basename，去掉路径分隔符与非法字符，空/异常回退到默认名。
 * @param {string} filename
 * @returns {string}
 */
function sanitizeFilename(filename) {
  try {
    if (typeof filename !== 'string') return DEFAULT_FILENAME
    let name = filename.trim()
    if (!name) return DEFAULT_FILENAME

    // 去掉目录部分（Windows 与 POSIX 分隔符都处理）
    name = name.replace(/^.*[\\/]/, '')
    // 去掉控制字符与文件系统非法字符
    name = name.replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, '')
    // 去掉首尾空白与结尾的点（Windows 不允许以点结尾）
    name = name.trim().replace(/[. ]+$/, '')

    if (!name || name === '.' || name === '..') return DEFAULT_FILENAME
    return name
  } catch (_e) {
    return DEFAULT_FILENAME
  }
}

/**
 * 把 canvas 导出为 PNG 文件下载。
 * @param {HTMLCanvasElement} canvas
 * @param {string} [filename='pic2line.png']
 * @returns {Promise<boolean>}
 */
export function exportCanvas(canvas, filename = DEFAULT_FILENAME) {
  return new Promise((resolve) => {
    try {
      if (!canvas || typeof canvas.toBlob !== 'function') {
        resolve(false)
        return
      }

      const safeName = sanitizeFilename(filename)

      // toBlob 本身可能同步抛错
      canvas.toBlob((blob) => {
        let url = null
        let anchor = null
        try {
          if (!blob) {
            resolve(false)
            return
          }

          if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
            resolve(false)
            return
          }

          url = URL.createObjectURL(blob)

          anchor = document.createElement('a')
          anchor.href = url
          anchor.download = safeName
          anchor.rel = 'noopener'
          anchor.style.position = 'fixed'
          anchor.style.left = '-9999px'
          anchor.style.top = '0'
          anchor.style.opacity = '0'

          const parent = document.body || document.documentElement
          parent.appendChild(anchor)
          anchor.click()

          // 点击后再延迟回收，避免部分浏览器在下载启动前就被 revoke
          setTimeout(() => {
            try {
              if (anchor && anchor.parentNode) anchor.parentNode.removeChild(anchor)
            } catch (_e) { /* ignore */ }
            try {
              if (url) URL.revokeObjectURL(url)
            } catch (_e) { /* ignore */ }
          }, 1000)

          resolve(true)
        } catch (_err) {
          try {
            if (anchor && anchor.parentNode) anchor.parentNode.removeChild(anchor)
          } catch (_e) { /* ignore */ }
          try {
            if (url) URL.revokeObjectURL(url)
          } catch (_e) { /* ignore */ }
          resolve(false)
        }
      }, 'image/png')
    } catch (_e) {
      resolve(false)
    }
  })
}

/**
 * canvas 转 dataURL 字符串（默认 PNG）。失败返回空字符串。
 * @param {HTMLCanvasElement} canvas
 * @param {string} [type='image/png']
 * @param {number} [quality=0.95]
 * @returns {string}
 */
export function canvasToDataURL(canvas, type = 'image/png', quality = 0.95) {
  try {
    if (!canvas || typeof canvas.toDataURL !== 'function') return ''

    const mime = typeof type === 'string' && type.trim() ? type.trim() : 'image/png'
    let q = typeof quality === 'number' && isFinite(quality) ? quality : 0.95
    if (q < 0) q = 0
    if (q > 1) q = 1

    const url = canvas.toDataURL(mime, q)
    return typeof url === 'string' ? url : ''
  } catch (_e) {
    return ''
  }
}
