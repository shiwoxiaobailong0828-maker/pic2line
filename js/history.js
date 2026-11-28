/**
 * history.js — Pic2Line 撤销/重做历史栈（零依赖，原生 ES Module）
 *
 * 语义（快照后置模型）：
 * - push(snapshot)：调用方在「每次操作结束后」压入当前画布状态快照；
 *   若此前发生过 undo，先丢弃被撤销的 redo 尾部（新操作使重做分支失效）；
 *   栈深超过 cap 时丢弃最旧快照。
 * - undo()：把游标前移一格并返回「应当恢复到的上一个快照」，不可撤销时返回 null。
 * - redo()：把游标后移一格并返回「应当恢复到的下一个快照」，不可重做时返回 null。
 * - 编辑器在 setSource 后先 push 一张空白初始快照作栈底，
 *   这样第一笔之后 undo() 能回到空白画布（详见 editor.js）。
 */
export class History {
  /**
   * @param {number} [cap=20] 栈深上限；非法值（非数字/非有限数/<1）回退为 20
   */
  constructor(cap) {
    let c = 20
    if (typeof cap === 'number' && isFinite(cap)) {
      c = Math.floor(cap)
    }
    this._cap = c >= 1 ? c : 20
    this._stack = []
    this._index = -1
  }

  /**
   * 压入操作结束后的快照；snapshot 为 null/undefined 时忽略。
   * @param {*} snapshot 画布状态快照（编辑器传入 ImageData）
   */
  push(snapshot) {
    if (snapshot === null || snapshot === undefined) return
    if (this._index < this._stack.length - 1) {
      this._stack.length = this._index + 1
    }
    this._stack.push(snapshot)
    if (this._stack.length > this._cap) {
      this._stack.shift()
    }
    this._index = this._stack.length - 1
  }

  /** @returns {boolean} 是否可撤销（游标不在栈底） */
  canUndo() {
    return this._index > 0
  }

  /** @returns {boolean} 是否可重做（游标不在栈顶） */
  canRedo() {
    return this._index >= 0 && this._index < this._stack.length - 1
  }

  /** 撤销：返回应恢复的上一个快照；不可撤销返回 null */
  undo() {
    if (!this.canUndo()) return null
    this._index -= 1
    return this._stack[this._index]
  }

  /** 重做：返回应恢复的下一个快照；不可重做返回 null */
  redo() {
    if (!this.canRedo()) return null
    this._index += 1
    return this._stack[this._index]
  }

  /** 当前游标指向的快照（即最近一次已提交状态）；空栈返回 null */
  current() {
    if (this._index < 0 || this._index >= this._stack.length) return null
    return this._stack[this._index]
  }

  /** 清空全部历史（栈与游标复位） */
  reset() {
    this._stack = []
    this._index = -1
  }
}
