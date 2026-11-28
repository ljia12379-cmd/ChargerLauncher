import fs from 'node:fs';
import path from 'node:path';
import { REGISTRY_FILE, DATA_DIR } from './paths.js';

const EMPTY = {
  version: 1,
  instances: [],
  settings: { autoEula: true, autoJre: true, defaultMemMb: 2048, javaPath: '' },
};

function ensure() {
  if (!fs.existsSync(REGISTRY_FILE)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(REGISTRY_FILE, JSON.stringify(EMPTY, null, 2), 'utf8');
  }
}

export function readRegistry() {
  ensure();
  try {
    const raw = JSON.parse(fs.readFileSync(REGISTRY_FILE, 'utf8'));
    return {
      ...EMPTY,
      ...raw,
      instances: Array.isArray(raw.instances) ? raw.instances : [],
      settings: { ...EMPTY.settings, ...(raw.settings || {}) },
    };
  } catch {
    return structuredClone(EMPTY);
  }
}

export function writeRegistry(reg) {
  ensure();
  const tmp = REGISTRY_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(reg, null, 2), 'utf8');
  fs.renameSync(tmp, REGISTRY_FILE);
  return reg;
}

export function listInstances() {
  return readRegistry().instances;
}

export function getInstance(id) {
  return readRegistry().instances.find((i) => i.id === id) || null;
}

export function upsertInstance(record) {
  const reg = readRegistry();
  const idx = reg.instances.findIndex((i) => i.id === record.id);
  if (idx >= 0) reg.instances[idx] = { ...reg.instances[idx], ...record };
  else reg.instances.push(record);
  writeRegistry(reg);
  return getInstance(record.id);
}

export function removeInstance(id) {
  const reg = readRegistry();
  const before = reg.instances.length;
  reg.instances = reg.instances.filter((i) => i.id !== id);
  writeRegistry(reg);
  return reg.instances.length < before;
}

export function getSettings() {
  return readRegistry().settings;
}

export function saveSettings(patch) {
  const reg = readRegistry();
  reg.settings = { ...reg.settings, ...patch };
  writeRegistry(reg);
  return reg.settings;
}
