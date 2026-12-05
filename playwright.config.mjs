import {existsSync} from 'node:fs';
import {defineConfig} from '@playwright/test';
import {chromium} from 'playwright-core';

const candidates = [process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH, process.env.CHROME_PATH,
  '/usr/bin/chromium', '/usr/bin/chromium-browser', '/opt/google/chrome/chrome', chromium.executablePath()]
  .filter(Boolean);
const executablePath = candidates.find(path => existsSync(path));
const channel = process.env.CINESCORE_BROWSER_CHANNEL;
const launchOptions = executablePath ? { executablePath } : {};

export default defineConfig({
  testDir:'./tests', workers:1, timeout:45000,
  use:{baseURL:`http://127.0.0.1:${process.env.PORT??4317}`, trace:'retain-on-failure',
    browserName:'chromium', ...(channel ? {channel} : {launchOptions})},
});
