// 宿主与锅巴面板共用的全局键。放在这里，面板就不必加载 ws 等连接依赖。
export const runtimeKey = Symbol.for('miao.llbot-adapter.rc.runtime')

export function fault(code, message, details = {}) {
  return Object.assign(new Error(message), { code, ...details })
}

export function qqId(value) {
  if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+$/.test(value))) throw fault('INVALID_ID', 'QQ/群号必须由数字组成')
  const id = Number(value)
  if (!Number.isSafeInteger(id) || id <= 0) throw fault('INVALID_ID', 'QQ/群号必须是正的安全整数')
  return id
}

export function loggerFor(logger = console) {
  return Object.fromEntries(['info', 'warn', 'error', 'debug'].map(level => [
    level, (...args) => (logger[level] || logger.log || (() => {})).call(logger, '[LLBot-Adapter]', ...args)
  ]))
}
