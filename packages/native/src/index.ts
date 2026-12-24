/**
 * Typed access to Chikitsa's own template code (bundled from V2-Hospital-Frontend by scripts/native/sync.ts).
 *
 * Everything that creates or migrates native template JSON goes through these functions, so the agent
 * never hand-writes block shapes. The bundle's editor store is a module-level singleton; every call here
 * is synchronous and resets it first, so calls cannot interleave.
 */
import { createRequire } from 'node:module';
import catalogJson from '../generated/catalog.json' with { type: 'json' };
import * as bundle from '../generated/chikitsa-native.js';
import type { Template, TemplateBlock, TemplateElement, TemplateField, TemplateType } from '../generated/native-types.ts';

export type { Template, TemplateBlock, TemplateElement, TemplateField, TemplateType, PageLayout, TableColumn, TotalsRow, ElementStyle } from '../generated/native-types.ts';

export interface NativeCatalog {
  source: { repository: string; commit: string; commitDate: string; branch: string; dirty: boolean; bundleSha256: string };
  schemaVersion: string;
  templateTypes: TemplateType[];
  supportedBlocks: { id: string; label: string; locked?: boolean }[];
  dataBindingKeys: string[];
  paperSizes: Record<string, { width: number; height: number }>;
  paperLimitsMm: { min: number; max: number };
  presets: Record<string, { name: string; layout: string[] }>;
}

export const catalog = catalogJson as unknown as NativeCatalog;

/** Identifies the native code version. Part of every plan hash, so a catalog change invalidates approvals. */
export const catalogVersion = `${catalog.schemaVersion}+${catalog.source.commit.slice(0, 12)}`;

const clone = <T>(value: T): T => structuredClone(value);
const store = () => bundle.useTemplateStore.getState();

export function isTemplateType(value: string): value is TemplateType {
  return (catalog.templateTypes as string[]).includes(value);
}

/** The template the editor creates for a new template of this type (Masters → PDF Templates → Create). */
export function defaultTemplate(type: TemplateType): Template {
  store().resetTemplate();
  store().setTemplateType(type);
  return clone(store().template);
}

/** Runs the same migrations the editor runs when it opens a saved template. */
export function migrate(template: Template): Template {
  store().resetTemplate();
  store().setTemplate(clone(template));
  return clone(store().template);
}

/**
 * A new block of this kind, exactly as the editor's Add Block creates it for this template type,
 * with a caller-chosen id so compiled output is deterministic.
 */
export function createBlock(templateType: TemplateType, blockType: string, id: string): TemplateBlock {
  if (!catalog.supportedBlocks.some((b) => b.id === blockType)) throw new Error(`Unknown native block kind "${blockType}".`);
  store().resetTemplate();
  store().setTemplateType(templateType);
  const before = new Set(Object.keys(store().template.blocks));
  store().addBlock(blockType);
  const created = Object.values(store().template.blocks).find((b) => !before.has(b.id));
  if (!created) throw new Error(`The native editor did not create a "${blockType}" block.`);
  return renameBlock(clone(created), id);
}

/** Renames a block and the `<blockId>__` prefix of its children, as the editor's own clone does. */
export function renameBlock(block: TemplateBlock, id: string): TemplateBlock {
  const prefix = `${block.id}__`;
  const walk = (els: TemplateElement[] | undefined): TemplateElement[] | undefined =>
    els?.map((e) => ({ ...e, id: e.id.startsWith(prefix) ? `${id}__${e.id.slice(prefix.length)}` : e.id, children: walk(e.children) }))
      .map((e) => (e.children === undefined ? (({ children: _c, ...rest }) => rest)(e) : e));
  const renamed: TemplateBlock = { ...block, id };
  const children = walk(block.children);
  if (children) renamed.children = children;
  return renamed;
}

export function infoFields(type: TemplateType): TemplateField[] {
  return clone(bundle.makeInfoFields(type));
}

/** The self-contained HTML the editor saves (embeds the template JSON for re-editing). */
export function toHtml(template: Template): string {
  return bundle.templateToHtml(clone(template));
}

export function dynamicFields(template: Template): unknown {
  return bundle.extractDynamicFields(clone(template));
}

export function extractFromHtml(html: string): Template | null {
  return bundle.extractTemplateFromHtml(html);
}

export function mockData(type: TemplateType): Record<string, any> {
  return clone(bundle.mockDataFor(type));
}

export function pageDimensionsMm(template: Pick<Template, 'pageLayout'>): { width: number; height: number } {
  return bundle.resolvePageDimensions(template.pageLayout);
}

/**
 * Adds the `<binding>_grouped` companions the saved HTML iterates over (BACKEND_DATA_CONTRACT §4.7.2),
 * grouping exactly as each table block of the template is configured.
 */
export function withGroupedTables(template: Template, data: Record<string, any>): Record<string, any> {
  const out = { ...data };
  for (const block of Object.values(template.blocks)) {
    const tc = block.tableConfig;
    if (!tc?.groupByKey || !Array.isArray(data[tc.dataBinding])) continue;
    out[`${tc.dataBinding}_grouped`] = bundle.groupTableData(data[tc.dataBinding], {
      groupByKey: tc.groupByKey, ...(tc.subGroupByKey ? { subGroupByKey: tc.subGroupByKey } : {}),
      sumField: tc.sumField ?? 'amount', currencyPrefix: tc.currencyPrefix ?? '₹',
    });
  }
  return out;
}

/** Body for Chikitsa's exact-print endpoint (`POST master/pdf-templates/render-preview`). */
export function renderRequest(template: Template, data: Record<string, any>) {
  return bundle.buildPdfRenderRequest(clone(template), data, 'render');
}

/**
 * The fields the editor sends on Save. Image compression and canvas position sync happen in the
 * browser and are deliberately not reproduced: saves go through the live editor, never from here.
 */
export function savePayloadPreview(template: Template) {
  return {
    name: template.name, type: template.type, mode: template.mode,
    ...(template.type === 'investigation_report' && template.service_id ? { service_id: template.service_id } : {}),
    ...(template.type === 'invoice' || template.type === 'receipt' ? { bill_type: template.bill_type ?? null } : {}),
  };
}
