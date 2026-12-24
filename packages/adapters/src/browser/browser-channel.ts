/**
 * Which browser Playwright starts. Development machines have Playwright's own Chromium; an operator's PC
 * usually does not, but every Windows 10/11 PC has Microsoft Edge, so the installed app uses Edge (with its
 * own separate profile folder, never the operator's personal Edge profile). Chrome is the last resort.
 */
import { existsSync } from 'node:fs';
import { chromium } from 'playwright';

export type BrowserChoice = { channel?: 'msedge' | 'chrome' };

export function browserChoice(env: NodeJS.ProcessEnv = process.env): BrowserChoice {
  const forced = env.CHIKITSA_BROWSER_CHANNEL;
  if (forced === 'msedge' || forced === 'chrome') return { channel: forced };
  if (forced === 'chromium') return {};
  try { if (existsSync(chromium.executablePath())) return {}; } catch { /* not installed */ }
  const edge = [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter(Boolean)
    .some((dir) => existsSync(`${dir}\\Microsoft\\Edge\\Application\\msedge.exe`));
  return { channel: edge ? 'msedge' : 'chrome' };
}
