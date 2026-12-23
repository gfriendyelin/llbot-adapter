import { createPanel } from './lib/guoba.js'
import { runtimeKey } from './lib/util.js'

// 锅巴约定的插件入口。与适配器启动无关，停用状态也可以编辑配置。
// 这里只引用轻量模块，不加载 ws 和连接层，依赖缺失时面板仍可打开。
export function supportGuoba() {
  const directory = new URL('./config/', import.meta.url)
  // 本机测试台自己分配连接，保存后由测试台应用，不需要读取运行时。
  const runtime = globalThis.localLab ? undefined : () => globalThis[runtimeKey]
  return createPanel(directory, process.env, runtime)
}
