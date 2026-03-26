import type { PlatformAdapter, PublishOptions, PublishResult, ProgressCallback } from './types'
import type { Locator, Page } from 'playwright-core'
import { randomDelay, humanClick, withTimeout } from '../humanize'

async function clickIfVisible(locator: Locator): Promise<boolean> {
  if (!(await locator.isVisible({ timeout: 1500 }).catch(() => false))) {
    return false
  }

  await locator.scrollIntoViewIfNeeded().catch(() => {})
  await locator.click().catch(() => {})
  return true
}

async function acceptBilibiliDeclarations(page: Page): Promise<void> {
  const declarationLabels = [
    'label:has-text("我已阅读")',
    'label:has-text("我已知晓")',
    'label:has-text("遵守")',
    'label:has-text("承诺")',
    'label:has-text("声明")',
    'label:has-text("原创")',
    'label:has-text("转载")',
    '[class*="checkbox"]:has-text("我已阅读")',
    '[class*="checkbox"]:has-text("声明")'
  ]

  for (const selector of declarationLabels) {
    const locator = page.locator(selector).first()
    if (await locator.isVisible({ timeout: 1000 }).catch(() => false)) {
      await locator.click().catch(() => {})
      await randomDelay(200, 400)
    }
  }
}

async function getClickablePublishButton(page: Page): Promise<Locator | null> {
  const selectors = [
    'button:has-text("立即投稿")',
    'button:has-text("确认并投稿")',
    'button:has-text("确认投稿")',
    'button:has-text("立即发布")',
    'button:has-text("发布稿件")',
    'button:has-text("投稿")',
    '.submit-add button',
    '.submit-add',
    '[class*="submit"] button',
    'button[class*="submit"]'
  ]

  for (const selector of selectors) {
    const locator = page.locator(selector)
    const count = await locator.count()
    for (let i = 0; i < count; i++) {
      const candidate = locator.nth(i)
      const visible = await candidate.isVisible({ timeout: 1000 }).catch(() => false)
      if (!visible) continue

      await candidate.scrollIntoViewIfNeeded().catch(() => {})
      const disabled = await candidate.isDisabled().catch(() => false)
      if (!disabled) return candidate
    }
  }

  return null
}

async function getPublishValidationHints(page: Page): Promise<string[]> {
  const candidates = await page
    .locator(
      [
        ':text("请选择分区")',
        ':text("请选择分类")',
        ':text("请选择类型")',
        ':text("请选择标签")',
        ':text("请输入标题")',
        ':text("标题不能为空")',
        ':text("请填写简介")',
        ':text("请勾选")',
        ':text("不能为空")',
        ':text("未通过校验")'
      ].join(', ')
    )
    .evaluateAll(nodes =>
      Array.from(new Set(nodes.map(node => node.textContent?.trim()).filter(Boolean) as string[]))
    )
    .catch(() => [])

  return candidates.slice(0, 6)
}

export const bilibili: PlatformAdapter = {
  name: 'bilibili',
  loginUrl: 'https://passport.bilibili.com/login',
  uploadUrl: 'https://member.bilibili.com/platform/upload/video/frame',

  async checkLogin(page: Page): Promise<boolean> {
    await page.goto('https://member.bilibili.com/platform/home', {
      waitUntil: 'domcontentloaded',
      timeout: 15000
    })
    await randomDelay(2000, 3000)
    // 未登录会被重定向到 passport.bilibili.com
    return !page.url().includes('passport.bilibili.com')
  },

  async publish(
    page: Page,
    options: PublishOptions,
    onProgress: ProgressCallback
  ): Promise<PublishResult> {
    const start = Date.now()

    try {
      // 1. 打开上传页
      onProgress('uploading', '正在打开B站上传页面...')
      await page.goto(this.uploadUrl, { waitUntil: 'domcontentloaded', timeout: 30000 })
      await randomDelay(2000, 4000)

      // 2. 上传视频文件
      onProgress('uploading', '正在上传视频...', 10)
      const fileInput = page.locator('input[type="file"]').first()
      await fileInput.setInputFiles(options.videoPath)

      // 3. 等待上传完成（最长10分钟）
      onProgress('uploading', '视频上传中，请稍候...', 30)
      await withTimeout(
        page.waitForSelector('.upload-success, :text("上传完成"), :text("重新上传")', {
          timeout: 600000
        }),
        600000,
        'B站视频上传'
      )
      onProgress('filling', '视频上传完成，填写信息...', 70)
      await randomDelay(2000, 4000)

      // 4. 填写标题
      const titleInput = page.locator(
        '.video-title input, input[maxlength="80"], input[placeholder*="标题"]'
      ).first()
      if (await titleInput.isVisible({ timeout: 3000 }).catch(() => false)) {
        await titleInput.clear()
        await titleInput.fill(options.title)
        await randomDelay(500, 1000)
      }

      // 5. 填写简介
      if (options.description) {
        const descInput = page.locator(
          'textarea[placeholder*="简介"], .ql-editor, [contenteditable="true"]'
        ).first()
        if (await descInput.isVisible({ timeout: 3000 }).catch(() => false)) {
          await descInput.click()
          await descInput.fill(options.description)
          await randomDelay(500, 1000)
        }
      }

      // 6. 添加标签（最多10个）
      for (const tag of options.tags.slice(0, 10)) {
        const tagInput = page.locator(
          '.tag-container input, input[placeholder*="标签"], input[placeholder*="Tag"]'
        ).first()
        if (await tagInput.isVisible({ timeout: 2000 }).catch(() => false)) {
          await tagInput.fill(tag)
          await page.keyboard.press('Enter')
          await randomDelay(300, 600)
        }
      }

      // 7. 上传封面（可选）
      if (options.coverPath) {
        const coverInput = page.locator(
          '.cover-upload input[type="file"], .cover-item input[type="file"]'
        ).first()
        if (await coverInput.count() > 0) {
          await coverInput.setInputFiles(options.coverPath)
          await randomDelay(2000, 3000)
        }
      }

      // 8. 点击投稿
      onProgress('publishing', '正在发布...', 90)
      await randomDelay(1000, 2000)
      await acceptBilibiliDeclarations(page)

      const submitBtn = await getClickablePublishButton(page)
      if (!submitBtn) {
        const hints = await getPublishValidationHints(page)
        throw new Error(
          hints.length > 0
            ? `未找到可点击的发布按钮，页面提示：${hints.join('；')}`
            : '未找到可点击的发布按钮，可能还有必填项未完成'
        )
      }

      await submitBtn.scrollIntoViewIfNeeded().catch(() => {})
      await humanClick(page, submitBtn).catch(async () => {
        await submitBtn.click({ force: true })
      })
      await randomDelay(800, 1500)

      // 有些账号会先出现确认弹窗
      const confirmButtons = [
        page.locator('button:has-text("确认投稿")').first(),
        page.locator('button:has-text("确认发布")').first(),
        page.locator('.bili-dialog button:has-text("确定")').first(),
        page.locator('[role="dialog"] button:has-text("确定")').first(),
        page.locator('button:has-text("继续发布")').first()
      ]
      for (const confirmBtn of confirmButtons) {
        if (await confirmBtn.isVisible({ timeout: 2500 }).catch(() => false)) {
          await randomDelay(500, 1000)
          await humanClick(page, confirmBtn).catch(async () => {
            await confirmBtn.click({ force: true })
          })
          break
        }
      }

      const publishStillVisible = await submitBtn.isVisible({ timeout: 3000 }).catch(() => false)
      const publishStillEnabled = publishStillVisible
        ? !(await submitBtn.isDisabled().catch(() => false))
        : false
      if (publishStillVisible && publishStillEnabled) {
        await submitBtn.click({ force: true }).catch(() => {})
        await randomDelay(800, 1500)
      }

      const immediateHints = await getPublishValidationHints(page)
      if (immediateHints.length > 0) {
        throw new Error(`B站页面仍有未完成校验：${immediateHints.join('；')}`)
      }

      // 9. 等待发布成功
      await Promise.any([
        page.waitForURL(
          url =>
            /\/success/i.test(url.href)
            || /upload-manager/i.test(url.href)
            || /platform\/home/i.test(url.href),
          { timeout: 45000 }
        ),
        page.waitForSelector(
          [
            ':text("投稿成功")',
            ':text("稿件投递成功")',
            ':text("稿件已提交")',
            ':text("投稿完成")',
            ':text("发布成功")',
            ':text("审核中")'
          ].join(', '),
          { timeout: 45000 }
        ),
        page.waitForSelector(
          [
            'a:has-text("查看稿件")',
            'a:has-text("稿件管理")',
            'button:has-text("继续投稿")',
            'button:has-text("再投一个")',
            ':text("内容管理")',
            ':text("稿件管理")'
          ].join(', '),
          { timeout: 45000 }
        )
      ])

      onProgress('success', '发布成功', 100)
      return {
        success: true,
        url: page.url(),
        duration: Date.now() - start
      }
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : String(err),
        duration: Date.now() - start
      }
    }
  }
}
