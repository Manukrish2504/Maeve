// test/preload.ts — every `bun test` run gets a throwaway MAEVE_HOME before any module binds it, so tests never touch the real ~/Maeve.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.MAEVE_HOME ??= mkdtempSync(join(tmpdir(), 'maeve-test-'));
