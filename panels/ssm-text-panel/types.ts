import { Procedure, Table } from "panels/ssm-qan-panel/types";

export enum TextMode {
  Code = 'code',
  HTML = 'html',
  Markdown = 'markdown',
}

export enum CodeLanguage {
  Go = 'go',
  Html = 'html',
  Json = 'json',
  Markdown = 'markdown',
  Plaintext = 'plaintext',
  Sql = 'sql',
  Typescript = 'typescript',
  Xml = 'xml',
  Yaml = 'yaml',
}

export interface Options {
  code?: CodeOptions;
  content: string;
  mode: TextMode;
  report?: boolean;
}

export interface CodeOptions {
  /**
   * The language passed to monaco code editor
   */
  language: CodeLanguage;
  showLineNumbers: boolean;
  showMiniMap: boolean;
}

export const defaultCodeOptions: Partial<CodeOptions> = {
  language: CodeLanguage.Plaintext,
  showLineNumbers: false,
  showMiniMap: false,
};

export interface TuningSetting {
  name: string;
  legends?: [string, string][];
  conclusion?(instance: string, current: string, proposed: string, extras: {[k: string]: any }): string;
  reports(instance: string, ts: TuningSetting, row: Element): Promise<TuningReport[]|undefined>;
}

export interface TuningReportImage {
  filename: string;
  dataURL: string;
}

export interface TuningReport {
  title: string;
  image: TuningReportImage;
  current: string;
  proposed: string;
  conclusion?: string;
}

export interface ExplainRow {
  Id:           number | null;
  SelectType:   string | null;
  Table:        string | null;
  Partitions:   string | null;
  CreateTable:  string | null;
  Type:         string | null;
  PossibleKeys: string | null;
  Key:          string | null;
  KeyLen:       string | null;
  Ref:          string | null;
  Rows:         number | null;
  Filtered:     number | null;
  Extra:        string | null;
}

export interface QueryReport {
  checksum: string;
  abstract: string;
  fingerprint: string;
  tables: Table[];
  procedures: Procedure[];
  instance_ids: number[];
  db: string;
  example: string;
  explain: string;
  percentage: number;
  query_count: number;
  query_time_sum: number;
  query_time_min: number;
  query_time_avg: number;
  query_time_med: number;
  query_time_p95: number;
  query_time_max: number;
}
