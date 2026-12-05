import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';

export function chromiumLaunchOptions(){
  const channel=process.env.CINESCORE_BROWSER_CHANNEL;
  if(channel)return {channel};
  const executablePath=[process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,process.env.CHROME_PATH,
    '/usr/bin/chromium','/usr/bin/chromium-browser','/opt/google/chrome/chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',chromium.executablePath()]
    .filter(Boolean).find(path=>existsSync(path));
  return executablePath?{executablePath}:{};
}
