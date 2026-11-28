/**
 * storage.js — Pic2Line 本地草稿存储（IndexedDB，零依赖）
 *
 * db: 'pic2line' / version 1 / store: 'drafts' / keyPath: 'id' / autoIncrement
 * 存缩略图 dataURL、线稿/涂层 PNG Blob（用于断点续涂）与元数据，不存原始照片。
 * 所有导出方法都做 try/catch，失败时返回 false / [] / null，绝不把异常抛给调用方。
 */

const DB_NAME = 'pic2line'
const DB_VERSION = 1
const STORE_NAME = 'drafts'

/** 已打开的数据库实例（惰性打开后缓存） */
let dbInstance = null
/** 正在打开中的 Promise，避免并发重复 open */
let dbOpening = null

/** 当前环境是否支持 IndexedDB（隐私模式下可能被禁用） */
function hasIndexedDB() {
  try {
    return typeof indexedDB !== 'undefined' && indexedDB !== null
  } catch (_e) {
    return false
  }
}

function isBlob(v) {
  try {
    return typeof Blob !== 'undefined' && v instanceof Blob
  } catch (_e) {
    return false
  }
}

function toPositiveInt(v) {
  const n = typeof v === 'number' && isFinite(v) ? Math.floor(v) : 0
  return n > 0 ? n : 0
}

/** 打开数据库（成功 resolve db，失败 reject） */
function openDatabase() {
  if (dbInstance) return Promise.resolve(dbInstance)
  if (dbOpening) return dbOpening

  dbOpening = new Promise((resolve, reject) => {
    if (!hasIndexedDB()) {
      reject(new Error('IndexedDB 不可用'))
      return
    }

    let request
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION)
    } catch (err) {
      reject(err)
      return
    }

    request.onupgradeneeded = () => {
      try {
        const db = request.result
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: 'id', autoIncrement: true })
          if (!store.indexNames.contains('updatedAt')) {
            store.createIndex('updatedAt', 'updatedAt', { unique: false })
          }
        }
      } catch (_e) {
        // 升级阶段的容错交给后续事务报错处理
      }
    }

    request.onsuccess = () => {
      const db = request.result
      // 其他标签页要求升级/关闭时，丢弃缓存，下次重新打开
      db.onversionchange = () => {
        try { db.close() } catch (_e) { /* ignore */ }
        if (dbInstance === db) dbInstance = null
      }
      dbInstance = db
      resolve(db)
    }

    request.onerror = () => {
      reject(request.error || new Error('打开数据库失败'))
    }

    request.onblocked = () => {
      reject(new Error('数据库被其他页面占用'))
    }
  })

  // 无论成败都清掉「打开中」标记：失败后下次调用可重试
  dbOpening = dbOpening.then(
    (db) => db,
    (err) => {
      dbOpening = null
      throw err
    }
  ).then(
    (db) => {
      dbOpening = null
      return db
    },
    (err) => {
      throw err
    }
  )

  return dbOpening
}

/**
 * 尝试初始化存储。成功返回 true；隐私模式 / 浏览器不支持时返回 false。
 * @returns {Promise<boolean>}
 */
export async function initStorage() {
  try {
    const db = await openDatabase()
    return !!db
  } catch (_e) {
    return false
  }
}

/**
 * 保存一份草稿。
 * @param {{name?: string, thumb?: string, lineBlob?: Blob, colorBlob?: Blob, width?: number, height?: number}} draft
 * @returns {Promise<number|null>} 新记录 id；失败返回 null
 */
export async function saveDraft(draft) {
  try {
    const db = await openDatabase()
    const source = draft && typeof draft === 'object' ? draft : {}
    const name = typeof source.name === 'string' && source.name.trim() ? source.name.trim() : '未命名作品'
    const thumb = typeof source.thumb === 'string' ? source.thumb : ''
    const lineBlob = isBlob(source.lineBlob) ? source.lineBlob : null
    const colorBlob = isBlob(source.colorBlob) ? source.colorBlob : null
    const now = Date.now()

    const record = {
      name,
      thumb,
      lineBlob,
      colorBlob,
      width: toPositiveInt(source.width),
      height: toPositiveInt(source.height),
      hasResume: !!(lineBlob && colorBlob),
      createdAt: now,
      updatedAt: now,
    }

    return await new Promise((resolve, reject) => {
      let transaction
      try {
        transaction = db.transaction(STORE_NAME, 'readwrite')
      } catch (err) {
        reject(err)
        return
      }

      const store = transaction.objectStore(STORE_NAME)
      let request
      try {
        request = store.add(record)
      } catch (err) {
        reject(err)
        return
      }

      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error || new Error('写入失败'))
      transaction.onerror = () => reject(transaction.error || new Error('写入事务失败'))
      transaction.onabort = () => reject(transaction.error || new Error('写入事务被中止'))
    })
  } catch (_e) {
    return null
  }
}

/**
 * 更新一条已有草稿（同一幅作品重复保存时用，避免刷屏）。
 * @param {number} id 已有记录 id
 * @param {object} draft 同 saveDraft 字段（未提供的字段保留原值）
 * @returns {Promise<number|null>} 更新后的 id；记录不存在或失败返回 null
 */
export async function updateDraft(id, draft) {
  try {
    if (typeof id === 'undefined' || id === null) return null
    const db = await openDatabase()
    const source = draft && typeof draft === 'object' ? draft : {}

    return await new Promise((resolve, reject) => {
      let transaction
      try {
        transaction = db.transaction(STORE_NAME, 'readwrite')
      } catch (err) {
        reject(err)
        return
      }
      const store = transaction.objectStore(STORE_NAME)
      let getReq
      try {
        getReq = store.get(id)
      } catch (err) {
        reject(err)
        return
      }
      getReq.onsuccess = () => {
        const existing = getReq.result
        if (!existing) { resolve(null); return }
        const now = Date.now()
        const lineBlob = isBlob(source.lineBlob) ? source.lineBlob : existing.lineBlob
        const colorBlob = isBlob(source.colorBlob) ? source.colorBlob : existing.colorBlob
        const record = {
          id: existing.id,
          name: typeof source.name === 'string' && source.name.trim() ? source.name.trim() : existing.name,
          thumb: typeof source.thumb === 'string' ? source.thumb : existing.thumb,
          lineBlob: lineBlob || null,
          colorBlob: colorBlob || null,
          width: toPositiveInt(source.width) || existing.width || 0,
          height: toPositiveInt(source.height) || existing.height || 0,
          hasResume: !!(lineBlob && colorBlob),
          createdAt: existing.createdAt,
          updatedAt: now,
        }
        let putReq
        try {
          putReq = store.put(record)
        } catch (err) {
          reject(err)
          return
        }
        putReq.onsuccess = () => resolve(putReq.result)
        putReq.onerror = () => reject(putReq.error || new Error('更新失败'))
      }
      getReq.onerror = () => reject(getReq.error || new Error('读取失败'))
      transaction.onerror = () => reject(transaction.error || new Error('更新事务失败'))
      transaction.onabort = () => reject(transaction.error || new Error('更新事务被中止'))
    })
  } catch (_e) {
    return null
  }
}

/**
 * 只保留最近 max 条草稿（按 updatedAt 倒序），多余的删除。失败静默忽略。
 * @param {number} [max=12]
 * @returns {Promise<void>}
 */
export async function pruneDrafts(max = 12) {
  try {
    const limit = toPositiveInt(max) || 12
    const items = await listDrafts()
    if (items.length <= limit) return
    for (let i = limit; i < items.length; i++) {
      await deleteDraft(items[i].id)
    }
  } catch (_e) {
    // 静默
  }
}

/**
 * 列出全部草稿，按 updatedAt 倒序（最新的在前）。
 * @returns {Promise<Array<{id:number,name:string,thumb:string,createdAt:number,updatedAt:number}>>}
 */
export async function listDrafts() {
  try {
    const db = await openDatabase()

    const items = await new Promise((resolve, reject) => {
      let transaction
      try {
        transaction = db.transaction(STORE_NAME, 'readonly')
      } catch (err) {
        reject(err)
        return
      }

      const store = transaction.objectStore(STORE_NAME)
      let request
      try {
        request = store.getAll()
      } catch (err) {
        reject(err)
        return
      }

      request.onsuccess = () => {
        resolve(Array.isArray(request.result) ? request.result : [])
      }
      request.onerror = () => reject(request.error || new Error('读取失败'))
      transaction.onerror = () => reject(transaction.error || new Error('读取事务失败'))
      transaction.onabort = () => reject(transaction.error || new Error('读取事务被中止'))
    })

    return items
      .filter((item) => item && typeof item.id !== 'undefined' && item.id !== null)
      .map((item) => ({
        id: item.id,
        name: typeof item.name === 'string' ? item.name : '',
        thumb: typeof item.thumb === 'string' ? item.thumb : '',
        hasResume: !!item.hasResume,
        createdAt: typeof item.createdAt === 'number' ? item.createdAt : 0,
        updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : 0,
      }))
      .sort((a, b) => b.updatedAt - a.updatedAt)
  } catch (_e) {
    return []
  }
}

/**
 * 读取单条草稿完整数据（含 lineBlob / colorBlob，用于断点续涂）。
 * @param {number} id
 * @returns {Promise<object|null>} 记录；失败/不存在返回 null
 */
export async function getDraft(id) {
  try {
    if (typeof id === 'undefined' || id === null) return null
    const db = await openDatabase()

    return await new Promise((resolve, reject) => {
      let transaction
      try {
        transaction = db.transaction(STORE_NAME, 'readonly')
      } catch (err) {
        reject(err)
        return
      }

      const store = transaction.objectStore(STORE_NAME)
      let request
      try {
        request = store.get(id)
      } catch (err) {
        reject(err)
        return
      }

      request.onsuccess = () => resolve(request.result || null)
      request.onerror = () => reject(request.error || new Error('读取失败'))
      transaction.onerror = () => reject(transaction.error || new Error('读取事务失败'))
      transaction.onabort = () => reject(transaction.error || new Error('读取事务被中止'))
    })
  } catch (_e) {
    return null
  }
}

/**
 * 删除一条草稿。失败时静默忽略。
 * @param {number} id
 * @returns {Promise<void>}
 */
export async function deleteDraft(id) {
  try {
    if (typeof id === 'undefined' || id === null) return
    const db = await openDatabase()

    await new Promise((resolve, reject) => {
      let transaction
      try {
        transaction = db.transaction(STORE_NAME, 'readwrite')
      } catch (err) {
        reject(err)
        return
      }

      const store = transaction.objectStore(STORE_NAME)
      let request
      try {
        request = store.delete(id)
      } catch (err) {
        reject(err)
        return
      }

      request.onsuccess = () => resolve()
      request.onerror = () => reject(request.error || new Error('删除失败'))
      transaction.onerror = () => reject(transaction.error || new Error('删除事务失败'))
      transaction.onabort = () => reject(transaction.error || new Error('删除事务被中止'))
    })
  } catch (_e) {
    // 按契约吞掉异常
  }
}

/**
 * 清空全部草稿。失败时静默忽略。
 * @returns {Promise<void>}
 */
export async function clearDrafts() {
  try {
    const db = await openDatabase()

    await new Promise((resolve, reject) => {
      let transaction
      try {
        transaction = db.transaction(STORE_NAME, 'readwrite')
      } catch (err) {
        reject(err)
        return
      }

      const store = transaction.objectStore(STORE_NAME)
      let request
      try {
        request = store.clear()
      } catch (err) {
        reject(err)
        return
      }

      request.onsuccess = () => resolve()
      request.onerror = () => reject(request.error || new Error('清空失败'))
      transaction.onerror = () => reject(transaction.error || new Error('清空事务失败'))
      transaction.onabort = () => reject(transaction.error || new Error('清空事务被中止'))
    })
  } catch (_e) {
    // 按契约吞掉异常
  }
}
