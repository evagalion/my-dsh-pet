'use strict'

// 会议中检测 —— 开会时让毒舌闭嘴，但状态提醒语音照常。
//
// 背景（12-11 实测）：这台机器上腾讯会议是独立 App（/Applications/TencentMeeting.app，
// 进程名 TencentMeeting），平时不开会时 pgrep -x TencentMeeting = 0，一开会主进程必然出现，
// 这是最干净的信号。企业微信/微信常驻后台（十几到几十个进程），不能用"进程存在"判断，
// 但它们开会时底层同样拉起腾讯会议引擎（WXWork/Log/TencentMeeting 目录可证），所以也落在
// 会议进程名里。osa / System Events 在本机辅助功能权限被拒（-10004），不能依赖前台窗口。
//
// 做法：定期跑一次 pgrep，把命中进程名的当成"会议中"。纯检测、只读，不注入、不读窗口内容。
// 检测函数做成可注入 runner，自检喂样本即可，不真跑系统命令。

const { execFile } = require('node:child_process')

// 会议主进程的精确进程名（pgrep -x 精确匹配，避免匹配到日志路径里的字符串）。
// 腾讯会议独立 App、企业微信会议/微信会议的腾讯会议引擎都叫 TencentMeeting / wemeet。
const DEFAULT_PROCS = ['TencentMeeting', 'wemeet', 'WeMeet']

let active = false // 缓存的最近一次检测结果
let lastCheckAt = 0
let checkTimer = null

function cfgOf(cfg) {
  const m = (cfg && cfg.meeting) || {}
  return {
    enabled: m.enabled !== false,
    procs: Array.isArray(m.procs) && m.procs.length ? m.procs : DEFAULT_PROCS,
    pollMs: Math.max(2000, Number(m.pollMs) || 5000),
  }
}

// 纯函数：从 pgrep -x 的输出判断有没有会议进程。每行是 pid 或 pid+命令行，命中即 true。
// 只认进程名出现在行首（pgrep -x 只输出 pid，pgrep -x -l 输出 "pid 名字"）。
function parseHit(stdout, procs) {
  const names = (procs || DEFAULT_PROCS).map((s) => String(s).toLowerCase())
  const lines = String(stdout || '')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
  for (const line of lines) {
    // 形如 "123 TencentMeeting" 或 "123"（pgrep -x 纯 pid 时无从得知名字，交给上层）
    const m = line.match(/^\d+\s+(.+)$/)
    if (m && names.includes(m[1].toLowerCase())) return true
    // 纯 pid 行：上层用逐个 pgrep 的方式，这里不会收到
  }
  return false
}

// 真检测：对每个进程名跑一次 pgrep -x，任一命中即在开会。
// 用 -x 精确匹配进程名（comm），不是完整命令行，避免误命中日志路径里的同名字符串。
function detectNow(cfg, runner) {
  const s = cfgOf(cfg)
  if (!s.enabled) return Promise.resolve(false)
  const run = runner || ((proc, cb) => execFile('pgrep', ['-x', proc], { timeout: 1500 }, cb))
  return new Promise((resolve) => {
    let done = false
    let remaining = s.procs.length
    if (!remaining) return resolve(false)
    let hit = false
    s.procs.forEach((proc) => {
      run(proc, (err, stdout) => {
        if (!done) {
          const ok = !err && /\d/.test(String(stdout || ''))
          if (ok) hit = true
          if (--remaining === 0) {
            done = true
            active = hit
            lastCheckAt = Date.now()
            resolve(hit)
          }
        }
      })
    })
  })
}

// 同步读缓存：毒舌触发时调这个，不发系统命令、不阻塞。
function isActive() {
  return active === true
}

// 启动周期检测；重复调用会先清掉旧定时器。selftest 时可不启动。
function start(cfg) {
  stop()
  const s = cfgOf(cfg)
  if (!s.enabled) return
  detectNow(cfg) // 立刻检测一次
  checkTimer = setInterval(() => detectNow(cfg), s.pollMs)
  if (checkTimer.unref) checkTimer.unref()
}

function stop() {
  if (checkTimer) {
    clearInterval(checkTimer)
    checkTimer = null
  }
}

function snapshot() {
  const c = cfgOf({ meeting: { enabled: true } })
  return {
    defaultProcs: c.procs.slice(),
    active,
    lastCheckAt,
    hasTimer: !!checkTimer,
    parseHitOk:
      parseHit('123 TencentMeeting\n456 WeCom', ['TencentMeeting']) === true &&
      parseHit('123 WeCom\n456 WeChatAppEx', ['TencentMeeting', 'wemeet']) === false,
  }
}

module.exports = { DEFAULT_PROCS, cfgOf, parseHit, detectNow, isActive, start, stop, snapshot }
