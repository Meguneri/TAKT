import {chromium} from 'playwright-core';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {resolveAuditBrowser} from '../../scripts/audit-python.mjs';

const browser = await chromium.launch({executablePath: resolveAuditBrowser(), headless: true});
try {
  const page = await browser.newPage({viewport: {width: 850, height: 660}, deviceScaleFactor: 1});
  await page.goto(pathToFileURL(resolve('output/concepts/takt-connection-refined-preview.html')).href);
  await page.waitForTimeout(300);
  await page.screenshot({path: resolve('output/concepts/takt-connection-refined-preview.png'), fullPage: true});
  await page.frameLocator('iframe').locator('.viz-carousel-next').click();
  await page.screenshot({path: resolve('output/concepts/takt-connection-refined-preview-2.png'), fullPage: true});
  await page.setViewportSize({width: 360, height: 720});
  await page.frameLocator('iframe').locator('.viz-carousel-previous').click();
  await page.screenshot({path: resolve('output/concepts/takt-connection-refined-mobile.png'), fullPage: true});
} finally {
  await browser.close();
}
