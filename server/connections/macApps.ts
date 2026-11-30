/**
 * Which of this Mac's apps (Mail, Calendar, Contacts) you have let Guildhall
 * use. Saved in .guildhall/mac-apps.json: per machine, never committed, so a
 * fresh clone asks again.
 *
 * Until you answer "yes", Guildhall never touches that app, so macOS never
 * shows its own permission prompt for it. A "no" sticks until you change it
 * in Connections → Mac apps.
 */
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

export const MAC_APPS = ['Mail', 'Calendar', 'Contacts'] as const;
export type MacApp = (typeof MAC_APPS)[number];

const Choice = z.enum(['yes', 'no']);
export const MacAppChoicesSchema = z.object({ Mail: Choice.optional(), Calendar: Choice.optional(), Contacts: Choice.optional() });
export type MacAppChoices = z.infer<typeof MacAppChoicesSchema>;

export class MacAppConsent {
  private choices: MacAppChoices;

  constructor(private file: string) {
    this.choices = MacAppConsent.read(file);
  }

  static at(root: string) {
    return new MacAppConsent(path.join(root, '.guildhall', 'mac-apps.json'));
  }

  private static read(file: string): MacAppChoices {
    try {
      return MacAppChoicesSchema.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
    } catch {
      return {};
    }
  }

  get(): MacAppChoices {
    return { ...this.choices };
  }

  allowed(app: MacApp) {
    return this.choices[app] === 'yes';
  }

  /** Merge in new answers (`null` forgets one, so Guildhall asks again). */
  set(input: unknown): MacAppChoices {
    const patch = z.record(z.enum(MAC_APPS), Choice.nullable()).parse(input);
    const next: MacAppChoices = { ...this.choices };
    for (const [app, v] of Object.entries(patch) as [MacApp, 'yes' | 'no' | null][]) {
      if (v === null) delete next[app];
      else next[app] = v;
    }
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(next, null, 2) + '\n');
    this.choices = next;
    return this.get();
  }
}

export const turnedOffMessage = (app: MacApp, choice?: 'yes' | 'no') =>
  choice === 'no'
    ? `You turned ${app} off for Guildhall. To use it, switch it on in Connections → Mac apps.`
    : `Guildhall hasn't been allowed to use ${app} yet. Allow it in Connections → Mac apps.`;
