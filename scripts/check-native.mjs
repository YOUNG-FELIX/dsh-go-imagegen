// 调用当前 dsh-go 安装自带的市场检查器；不复制一份容易过期的 schema。
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const home = process.env.DSH_HOME || join(homedir(), '.dsh')
const checker = join(home, 'dsh-go', 'tools', 'check-native.mjs')
if (!existsSync(checker)) {
  console.error(`找不到 dsh-go 检查器：${checker}`)
  process.exit(2)
}
const result = spawnSync(process.execPath, [checker, process.cwd(), ...process.argv.slice(2)], { stdio: 'inherit' })
process.exit(result.status ?? 1)
