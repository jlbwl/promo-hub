// 渲染抖音头图素材：HTML → PNG（Playwright Chromium，1:1 像素）
// 用法：node render.mjs
import { chromium } from '@playwright/test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(here, '..');

const jobs = [
  { src: 'avatar-1080x1080.html', out: '金卢比做单工作室-抖音头像-1080x1080.png', width: 1080, height: 1080 },
  { src: 'banner-1125x633.html', out: '金卢比做单工作室-抖音主页背景-1125x633.png', width: 1125, height: 633 },
];

const browser = await chromium.launch();
try {
  for (const job of jobs) {
    const page = await browser.newPage({
      viewport: { width: job.width, height: job.height },
      deviceScaleFactor: 1,
    });
    await page.goto(pathToFileURL(path.join(here, job.src)).href, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: path.join(outDir, job.out), fullPage: false });
    console.log(`ok  ${job.out}  ${job.width}x${job.height}`);
    await page.close();
  }
} finally {
  await browser.close();
}
