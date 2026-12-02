// whatsapp-code's look in the terminal: a Claude Code color theme in WhatsApp green (the logo,
// accents and prompt border), the spinner saying what it is waiting for, and the privacy note as
// the startup announcement. Claude Code reads custom themes from <config>/themes/<slug>.json and
// selects one with "theme": "custom:<slug>"; the launcher writes the two theme files and passes
// the rest through --settings, so nothing else in the person's config changes.
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import path from 'node:path';

const GREEN = '#25d366', DEEP = '#1f9d6b';
const overrides = light => ({
  clawd_body: light ? DEEP : GREEN,          // the logo
  claude: light ? DEEP : GREEN,              // accents
  claudeShimmer: light ? '#25d366' : '#7ef0a8',
  promptBorder: DEEP,
  promptBorderShimmer: light ? '#25d366' : '#3fe08a'
});
export const THEMES = {
  'whatsapp-code-dark': {name: 'whatsapp-code (dark)', base: 'dark', overrides: overrides(false)},
  'whatsapp-code-light': {name: 'whatsapp-code (light)', base: 'light', overrides: overrides(true)}
};

// Light or dark follows the person's own Claude Code theme when it says light; dark otherwise.
export async function installSkin(env = process.env) {
  const config = env.CLAUDE_CONFIG_DIR || path.join(homedir(), '.claude');
  let own = '';
  try { own = JSON.parse(await readFile(path.join(config, 'settings.json'), 'utf8')).theme ?? ''; } catch {}
  const slug = /light/.test(own) ? 'whatsapp-code-light' : 'whatsapp-code-dark';
  try {
    await mkdir(path.join(config, 'themes'), {recursive: true});
    for (const [name, theme] of Object.entries(THEMES)) {
      const file = path.join(config, 'themes', `${name}.json`);
      const text = JSON.stringify(theme, null, 2) + '\n';
      if (await readFile(file, 'utf8').catch(() => null) !== text) await writeFile(file, text);
    }
  } catch { return {}; }  // an unwritable config keeps Claude Code's own theme
  return {theme: `custom:${slug}`};
}

export const skinSettings = bot => ({
  spinnerVerbs: {mode: 'replace', verbs: ['Waiting on WhatsApp', `Asking ${bot}`, 'Reading the reply']},
  companyAnnouncements: [`whatsapp-code: ${bot} via WhatsApp. Prompts and tool results go to Meta AI through your linked account. Experimental.`]
});
