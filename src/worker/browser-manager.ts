import type { BrowserContext } from 'playwright-core'
import { existsSync } from 'fs'
import { homedir } from 'os'

// 使用动态 import，允许在 patchright 不可用时回退到 playwright
let chromiumModule: typeof import('playwright-core').chromium | null = null

async function getChromium() {
  if (chromiumModule) return chromiumModule

  try {
    // 优先使用 patchright（反检测版）
    const patchright = await import('patchright')
    chromiumModule = patchright.chromium
    console.log('[browser] Using patchright (anti-detect)')
  } catch {
    // 回退到 playwright
    const playwright = await import('playwright-core')
    chromiumModule = playwright.chromium
    console.log('[browser] Using playwright-core (fallback)')
  }

  return chromiumModule
}

const CHROME_PATH_ENV_VARS = ['MULTI_PUBLISHER_CHROME_PATH', 'CHROME_PATH'] as const

function getChromeCandidates(): string[] {
  const homeApps = `${homedir()}/Applications`

  switch (process.platform) {
    case 'darwin':
      return [
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        `${homeApps}/Google Chrome.app/Contents/MacOS/Google Chrome`,
        '/Applications/Google Chrome Beta.app/Contents/MacOS/Google Chrome Beta',
        '/Applications/Google Chrome Dev.app/Contents/MacOS/Google Chrome Dev',
        '/Applications/Chromium.app/Contents/MacOS/Chromium'
      ]
    case 'win32':
      return [
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'
      ]
    case 'linux':
      return [
        '/usr/bin/google-chrome',
        '/usr/bin/google-chrome-stable',
        '/usr/bin/chromium',
        '/usr/bin/chromium-browser'
      ]
    default:
      return []
  }
}

function resolveChromeExecutablePath(): string | undefined {
  for (const envVar of CHROME_PATH_ENV_VARS) {
    const value = process.env[envVar]?.trim()
    if (value && existsSync(value)) return value
  }

  return getChromeCandidates().find(candidate => existsSync(candidate))
}

export interface LaunchConfig {
  profileDir: string
  headed?: boolean
  slowMo?: number
}

export async function launchBrowser(config: LaunchConfig): Promise<BrowserContext> {
  const chromium = await getChromium()
  const executablePath = resolveChromeExecutablePath()
  const errors: string[] = []

  const launchOptions = {
    headless: false, // 始终有头模式，用户需要看到浏览器操作
    viewport: { width: 1280, height: 800 },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    slowMo: config.slowMo ?? 0,
    args: [
      '--disable-blink-features=AutomationControlled',
      '--disable-background-mode',
      '--disable-background-networking',
      '--no-sandbox',
      '--disable-dev-shm-usage'
    ],
    ignoreDefaultArgs: ['--enable-automation']
  } as const

  const attempts = [
    executablePath
      ? {
          label: `executablePath=${executablePath}`,
          options: { ...launchOptions, executablePath }
        }
      : null,
    {
      label: 'channel=chrome',
      options: { ...launchOptions, channel: 'chrome' as const }
    }
  ].filter(Boolean) as {
    label: string
    options:
      | (typeof launchOptions & { executablePath: string })
      | (typeof launchOptions & { channel: 'chrome' })
  }[]

  for (const attempt of attempts) {
    try {
      return await chromium.launchPersistentContext(config.profileDir, attempt.options)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      errors.push(`${attempt.label}: ${message}`)
    }
  }

  throw new Error(
    [
      '无法启动 Chrome。',
      '请确认系统已安装 Google Chrome，或者设置 MULTI_PUBLISHER_CHROME_PATH / CHROME_PATH 指向浏览器可执行文件。',
      ...errors
    ].join('\n')
  )
}

export async function closeBrowser(context: BrowserContext): Promise<void> {
  try {
    await context.close()
  } catch {
    // 静默处理关闭错误
  }
}
