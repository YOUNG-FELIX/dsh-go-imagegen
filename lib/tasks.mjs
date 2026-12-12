// 视频任务账本：只存恢复轮询所需的元数据，不保存 API key 或参考素材。
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'

// 队列必须按账本路径全局共享：工具每次 execute 都会新建 Store，
// 实例级 queue 会让并发任务互相覆盖，丢掉用于恢复轮询的 task id。
const queues = new Map()

export class VideoTaskStore {
  constructor(outDir) {
    // 账本固定落在 DSH_HOME 下，不再随输出目录（outDir）漂移：改了 outDir
    // 旧任务仍查得到。旧位置（输出目录的父级）只作读取回落；put() 经
    // list() 合并，第一次写入后旧任务自然迁入新文件。
    const home = process.env.DSH_HOME || join(homedir(), '.dsh')
    this.file = join(home, 'dsh-go-imagegen', 'video-tasks.json')
    this.legacyFile = join(dirname(resolve(outDir)), 'dsh-go-imagegen', 'video-tasks.json')
  }

  async list() {
    const read = async (file) => {
      try {
        const value = JSON.parse(await readFile(file, 'utf8'))
        return Array.isArray(value.tasks) ? value.tasks : []
      } catch { return [] }
    }
    const current = await read(this.file)
    if (current.length > 0 || this.legacyFile === this.file) return current
    return read(this.legacyFile)
  }

  async get(id) {
    const key = String(id || '').trim()
    if (!key) return undefined
    return (await this.list()).find((task) => task.id === key)
  }

  /** 同进程、同账本的所有实例串行读改写，再用唯一临时文件原子替换。 */
  put(record) {
    const previous = queues.get(this.file) ?? Promise.resolve()
    const run = previous.then(async () => {
      const tasks = await this.list()
      const index = tasks.findIndex((task) => task.id === record.id)
      const clean = {
        id: String(record.id), provider: String(record.provider), model: String(record.model),
        path: String(record.path || ''), status: String(record.status || 'submitted'),
        createdAt: Number(record.createdAt) || Date.now(), updatedAt: Date.now(),
      }
      if (index >= 0) tasks[index] = { ...tasks[index], ...clean }
      else tasks.unshift(clean)
      const dir = dirname(this.file)
      await mkdir(dir, { recursive: true })
      const tmp = `${this.file}.${process.pid}.${randomUUID()}.tmp`
      try {
        await writeFile(tmp, JSON.stringify({ version: 1, tasks: tasks.slice(0, 100) }, null, 2), { mode: 0o600 })
        await rename(tmp, this.file)
      } finally {
        // rename 成功后 tmp 已不存在；失败时由调用者收到原始错误。
        await rm(tmp, { force: true }).catch(() => {})
      }
      return clean
    })
    const tail = run.catch(() => {})
    queues.set(this.file, tail)
    void tail.finally(() => { if (queues.get(this.file) === tail) queues.delete(this.file) })
    return run
  }
}
