import { readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

import { LOCALES, t, ui } from '../i18n';
import {
  MACHINES,
  RAM_TOTAL,
  STORAGE_TOTAL,
  WORKSTATION_RAM,
} from './hardware';
import { SERVICES } from './services';

const SRC_DIR = join(import.meta.dirname, '..');

/** Source files (outside data/hardware.ts) that write the figure down literally. */
function filesQuoting(figure: string): string[] {
  const sourceFiles = readdirSync(SRC_DIR, {
    recursive: true,
    encoding: 'utf8',
  }).filter((file) => /\.(ts|astro)$/.test(file));

  return sourceFiles.filter((file) => {
    if (file.split(sep).join('/') === 'data/hardware.ts') {
      return false;
    }
    return readFileSync(join(SRC_DIR, file), 'utf8').includes(figure);
  });
}

describe('MACHINES', () => {
  it.each(LOCALES)(
    'gives every machine a translated role line in %s',
    (locale) => {
      for (const machine of MACHINES) {
        expect(ui.en[machine.roleKey], machine.id).toBeTruthy();
        expect(t(locale, machine.roleKey), machine.id).not.toBe(
          machine.roleKey,
        );
      }
    },
  );

  it('describes at least the server and the workstation', () => {
    expect(MACHINES.length).toBeGreaterThanOrEqual(2);
  });

  it('gives every machine a unique id and terminal title', () => {
    const ids = MACHINES.map((machine) => machine.id);
    const titles = MACHINES.map((machine) => machine.terminalTitle);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(titles).size).toBe(titles.length);
  });

  it('starts every machine with CPU then memory, so the sheets line up', () => {
    for (const machine of MACHINES) {
      expect(machine.specs[0]?.labelKey, machine.id).toBe('homelab.hw.cpu');
      expect(machine.specs[1]?.labelKey, machine.id).toBe('homelab.hw.ram');
    }
  });

  it('resolves every label and value key in every locale', () => {
    for (const machine of MACHINES) {
      expect(t('en', machine.titleKey)).not.toBe(machine.titleKey);
      expect(machine.specs.length).toBeGreaterThan(0);
      for (const spec of machine.specs) {
        for (const locale of LOCALES) {
          expect(t(locale, spec.labelKey), spec.labelKey).not.toBe(
            spec.labelKey,
          );
        }
        if (spec.valueKey !== undefined) {
          expect(ui.en[spec.valueKey], spec.valueKey).toBeTruthy();
        } else {
          expect(spec.value?.trim(), `${machine.id} value`).toBeTruthy();
        }
      }
    }
  });

  it('gives every spec exactly one source of its value', () => {
    for (const machine of MACHINES) {
      for (const spec of machine.specs) {
        const hasLiteral = spec.value !== undefined;
        const hasKey = spec.valueKey !== undefined;
        expect(hasLiteral !== hasKey, `${machine.id}/${spec.labelKey}`).toBe(
          true,
        );
      }
    }
  });
});

describe('STORAGE_TOTAL', () => {
  it('is a plain capacity figure', () => {
    expect(STORAGE_TOTAL).toMatch(/^\d+ TB$/);
  });

  it('is what the copy quotes in every locale', () => {
    for (const locale of LOCALES) {
      expect(t(locale, 'section.homelabTeaser.text')).toContain(STORAGE_TOTAL);
      expect(t(locale, 'homelab.hw.storage.value')).toContain(STORAGE_TOTAL);
      expect(t(locale, 'notFound.message')).toContain(STORAGE_TOTAL);
    }
    const bulkStorage = SERVICES.find(
      (service) => service.name === 'Bulk Storage',
    );
    for (const locale of LOCALES) {
      expect(bulkStorage?.description[locale]).toContain(STORAGE_TOTAL);
    }
  });

  it('is the only place the figure is written down', () => {
    expect(filesQuoting(STORAGE_TOTAL)).toEqual([]);
  });
});

describe('RAM_TOTAL', () => {
  it('is a plain capacity figure', () => {
    expect(RAM_TOTAL).toMatch(/^\d+ GB$/);
  });

  it('is what the server spec sheet quotes', () => {
    const server = MACHINES.find((machine) => machine.id === 'server');
    const ram = server?.specs.find(
      (spec) => spec.labelKey === 'homelab.hw.ram',
    );
    expect(ram?.value).toContain(RAM_TOTAL);
  });

  it('is the only place the figure is written down', () => {
    expect(filesQuoting(RAM_TOTAL)).toEqual([]);
  });
});

describe('WORKSTATION_RAM', () => {
  const workstation = MACHINES.find((machine) => machine.id === 'workstation');
  const specValue = (labelKey: string) =>
    workstation?.specs.find((spec) => spec.labelKey === labelKey)?.value;

  it('is a plain memory figure', () => {
    expect(WORKSTATION_RAM).toMatch(/^\d+ GB DDR5$/);
  });

  it('is what the workstation spec sheet quotes', () => {
    expect(specValue('homelab.hw.ram')).toBe(WORKSTATION_RAM);
  });

  it('is the system memory, not the GPU memory', () => {
    const [ramFigure] = WORKSTATION_RAM.split(' DDR');
    expect(specValue('homelab.hw.gpu')).not.toContain(ramFigure);
  });
});
