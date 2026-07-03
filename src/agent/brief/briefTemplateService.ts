import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { BriefTemplate } from '@prisma/client';
import { env } from '../../config/env';
import { prisma as defaultPrisma } from '../../db/prisma';
import { logger } from '../../utils/logger';
import { BRIEF_DOCX_MIME } from './briefDocxParser';

/**
 * BriefTemplate management (spec §1.1, §5.2, §5.3). The active DOCX template the
 * bot sends to clients. Files are stored on disk (like receipts) and served via
 * an admin route. The shipped default (assets/brief/brief-template.docx) is
 * seeded as the active template at boot when none exists. Prisma is injectable
 * so the flow is unit-testable without a live DB.
 */

export interface BriefTemplateDeps {
  prisma?: any;
}

/** Absolute brief storage dir (templates + uploaded files), created on demand. */
export function briefStorageDir(): string {
  const dir = path.isAbsolute(env.BRIEF_STORAGE_DIR)
    ? env.BRIEF_STORAGE_DIR
    : path.join(process.cwd(), env.BRIEF_STORAGE_DIR);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  return dir;
}

/** Path to the shipped default template (resolved from a few candidate roots). */
export function defaultBriefTemplatePath(): string {
  const candidates = [
    path.resolve(__dirname, '../../../assets/brief/brief-template.docx'),
    path.resolve(process.cwd(), 'assets/brief/brief-template.docx'),
  ];
  return candidates.find((p) => existsSync(p)) ?? candidates[candidates.length - 1];
}

export async function getActiveBriefTemplate(deps: BriefTemplateDeps = {}): Promise<BriefTemplate | null> {
  const prisma = deps.prisma ?? defaultPrisma;
  return prisma.briefTemplate
    .findFirst({ where: { isActive: true }, orderBy: { createdAt: 'desc' } })
    .catch(() => null);
}

export async function getBriefTemplateById(id: string, deps: BriefTemplateDeps = {}): Promise<BriefTemplate | null> {
  const prisma = deps.prisma ?? defaultPrisma;
  return prisma.briefTemplate.findUnique({ where: { id } }).catch(() => null);
}

export async function listBriefTemplates(deps: BriefTemplateDeps = {}): Promise<BriefTemplate[]> {
  const prisma = deps.prisma ?? defaultPrisma;
  return prisma.briefTemplate.findMany({ orderBy: { createdAt: 'desc' } }).catch(() => []);
}

/**
 * Read a template's file bytes. Falls back to the shipped default file when the
 * stored path is missing (e.g. a fresh clone whose data/ dir was not deployed).
 */
export function readBriefTemplateBuffer(template: Pick<BriefTemplate, 'filePath'>): Buffer | null {
  if (template.filePath && existsSync(template.filePath)) {
    try {
      return readFileSync(template.filePath);
    } catch (error) {
      logger.warn({ err: error instanceof Error ? error.message : error }, 'brief template read failed');
    }
  }
  const fallback = defaultBriefTemplatePath();
  return existsSync(fallback) ? readFileSync(fallback) : null;
}

export interface CreateBriefTemplateInput {
  name: string;
  buffer: Buffer;
  fileName: string;
  mimeType?: string;
  makeActive?: boolean;
}

export async function createBriefTemplate(
  input: CreateBriefTemplateInput,
  deps: BriefTemplateDeps = {},
): Promise<BriefTemplate> {
  const prisma = deps.prisma ?? defaultPrisma;
  const version = (await prisma.briefTemplate.count().catch(() => 0)) + 1;
  const created: BriefTemplate = await prisma.briefTemplate.create({
    data: {
      name: input.name,
      version,
      fileUrl: '',
      fileName: input.fileName,
      mimeType: input.mimeType ?? BRIEF_DOCX_MIME,
      fileSize: input.buffer.length,
      isActive: false,
    },
  });

  const filePath = path.join(briefStorageDir(), `${created.id}.docx`);
  writeFileSync(filePath, input.buffer);
  const updated: BriefTemplate = await prisma.briefTemplate.update({
    where: { id: created.id },
    data: { filePath, fileUrl: `/admin/brief/templates/${created.id}/file` },
  });

  if (input.makeActive) return (await setActiveBriefTemplate(created.id, deps)) ?? updated;
  return updated;
}

/** Make one template active; all others become inactive (single active). */
export async function setActiveBriefTemplate(
  id: string,
  deps: BriefTemplateDeps = {},
): Promise<BriefTemplate | null> {
  const prisma = deps.prisma ?? defaultPrisma;
  await prisma.briefTemplate.updateMany({ where: { isActive: true }, data: { isActive: false } });
  return prisma.briefTemplate.update({ where: { id }, data: { isActive: true } }).catch(() => null);
}

/**
 * Seed the shipped default template as the active one if the table is empty.
 * Safe to call at boot; never overwrites an admin-uploaded template.
 */
export async function ensureDefaultBriefTemplate(deps: BriefTemplateDeps = {}): Promise<void> {
  const prisma = deps.prisma ?? defaultPrisma;
  try {
    const count = await prisma.briefTemplate.count();
    if (count > 0) return;
    const source = defaultBriefTemplatePath();
    if (!existsSync(source)) {
      logger.warn({ source }, 'default brief template asset missing — skipping seed');
      return;
    }
    await createBriefTemplate(
      {
        name: 'Бриф на разработку проекта',
        buffer: readFileSync(source),
        fileName: 'БРИФ НА РАЗРАБОТКУ ПРОЕКТА.docx',
        mimeType: BRIEF_DOCX_MIME,
        makeActive: true,
      },
      deps,
    );
    logger.info('brief default template seeded (was empty)');
  } catch (error) {
    logger.warn({ err: error instanceof Error ? error.message : error }, 'ensureDefaultBriefTemplate skipped');
  }
}
