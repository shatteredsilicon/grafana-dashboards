
import React, { useEffect, useRef, useState } from 'react';
import DangerouslySetHtmlContent from 'dangerously-set-html-content';
import { useDebounce } from 'react-use';
import { css, cx } from '@emotion/css';
import { GrafanaTheme2, PanelProps, InterpolateFunction, textUtil, renderTextPanelMarkdown, rangeUtil, TimeRange } from '@grafana/data';
import { CodeEditor, ScrollContainer, useStyles2 } from '@grafana/ui';
import html2canvas from 'html2canvas';
import JSZip from 'jszip';
import { saveAs } from 'file-saver';
import Mustache from 'mustache';
import * as beautify from 'beautify';
import escape from 'markdown-escape';
import { useInstance, Instance, Subsystem } from 'panels/useInstance';

import { defaultCodeOptions, ExplainRow, Options, QueryReport, TextMode, TuningReport, TuningReportImage, TuningSetting } from '../types';
import { humanize } from 'panels/utils';

import reportMD from '../report.md';
import ssLogo from '../SS-LOCKUP_BLACKBLOCK_HORIZONTAL-x150.png';
import refDoc from '../reference.odt';
import luaFilter from '../filter.lua';
import { ToolReport } from 'panels/types';
import { Procedure, Table, QueryInfoResult, DBObjectType } from 'panels/ssm-qan-panel/types';
import { locationService } from '@grafana/runtime';

interface Props extends PanelProps<Options> { }

export const TextPanel: React.FC<Props> = ({options, timeRange, width, height, data, replaceVariables, onChangeTimeRange}) => {
  const domRef = useRef<HTMLDivElement | null>(null);

  const instances = useInstance(replaceVariables)?.allInstances?.filter(i => i.Subsystem === Subsystem.MySQL);

  const styles = useStyles2(getStyles);
  const [processed, setProcessed] = useState<Options>({
    mode: options.mode,
    content: processContent(options, replaceVariables),
  });

  const tuningSettings: TuningSetting[] = [
   {
      name: 'table_definition_cache',
      legends: [['Count', 'Last']],
      conclusion: tableDefCacheConclusion,
      reports: generalTuningReport
    },
    {
      name: 'table_open_cache',
      conclusion: tableOpenCacheConclusion,
      reports: generalTuningReport
    },
    {
      name: 'innodb_log_buffer_size',
      reports: generalTuningReport
    },
    {
      name: 'innodb_redo_log_capacity/innodb_log_file_size',
      conclusion: innodbLogFileSizeConclusion,
      reports: generalTuningReport
    },
    {
      name: 'innodb_io_capacity_max/innodb_io_capacity',
      legends: [['Max Disk I/O', 'Min'], ['Max Disk I/O', 'Max']],
      conclusion: innodbIOCapConclusion,
      reports: twinTuningReport
    },
    {
      name: 'innodb_read_io_threads',
      conclusion: innodbReadIOThConclusion,
      reports: generalTuningReport
    },
    {
      name: 'innodb_write_io_threads',
      conclusion: innodbWriteIOThConclusion,
      reports: generalTuningReport
    },
    {
      name: 'thread_cache_size',
      conclusion: threadCacheSizeConclusion,
      reports: generalTuningReport
    },
    {
      name: 'innodb_buffer_pool_size',
      legends: [['Index Size', 'Last'], ['RAM', 'Last']],
      conclusion: innodbBufPoolSizeConclusion,
      reports: generalTuningReport
    },
    {
      name: 'key_buffer_size',
      legends: [['Index Size', 'Last']],
      conclusion: keyBufSizeConclusion,
      reports: generalTuningReport
    },
    {
      name: 'aria_pagecache_buffer_size',
      reports: generalTuningReport
    },
    {
      name: 'binlog_cache_size',
      reports: generalTuningReport
    },
    {
      name: 'binlog_stmt_cache_size',
      reports: generalTuningReport
    },
    {
      name: 'tmp_table_size',
      reports: generalTuningReport
    },
    {
      name: 'innodb_adaptive_hash_index',
      reports: generalTuningReport
    }
  ];

  useDebounce(
    () => {
      const content = processContent(options, replaceVariables);
      if (content !== processed.content || options.mode !== processed.mode) {
        setProcessed({
          mode: options.mode,
          content,
        });
      }
    },
    100,
    [options]
  );

  if (processed.mode === TextMode.Code) {
    const code = options.code ?? defaultCodeOptions;
    return (
      <CodeEditor
        key={`${code.showLineNumbers}/${code.showMiniMap}`} // will reinit-on change
        value={processed.content}
        language={code.language ?? defaultCodeOptions.language!}
        width={width}
        height={height}
        containerStyles={styles.codeEditorContainer}
        showMiniMap={code.showMiniMap}
        showLineNumbers={code.showLineNumbers}
        readOnly={true}
      />
    );
  }

  async function tuningReports(instance: string, zip: JSZip, delay?: number): Promise<TuningReport[]> {
    return new Promise(resolver => setTimeout(async ()=>{
      const reports: TuningReport[] = [];
      const elems = document.body.querySelectorAll<HTMLElement>('span[role="heading"]');
      for (let i = 0; i < elems.length; i++) {
        const elem = elems.item(i);

        const settings = tuningSettings.find(ts => ts.name === elem.innerText);
        if (!settings) continue;

        const rs = await settings.reports(instance, settings, elem);
        rs?.forEach(report => {
          zip.file(`${instance}/${report.image.filename}`, report.image.dataURL.split(';base64,')[1], {base64: true});
          reports.push(report);
          reports.map(()=>'').join('|')
        })
      }

      resolver(reports);
    }, delay ?? 5000));
  }

  async function queryReports(instances: Instance[], timeRange: TimeRange, load: number): Promise<QueryReport[]> {
    return fetch(`/qan-api/qan/summary-queries?begin=${timeRange.from.toISOString().replace(/Z$/, '')}&end=${timeRange.to.toISOString().replace(/Z$/, '')}&load=${load}&${instances.map(instance => `uuids[]=${instance.UUID}`).join('&')}`, {
      headers: {
        'Content-Type': 'application/json',
      }
    })
      .then<QueryReport[]>(res => res.json())
  }

  async function toolReport(instance: string, type: string): Promise<ToolReport> {
    return fetch(`/managed/v0/nodes/${instance}/tool-report?type=${type}`, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
      }
    })
      .then<ToolReport>(res => res.json());
  }

  async function toolReports(instance: string): Promise<ToolReport[]> {
    return Promise.all([toolReport(instance, 'pt-duplicate-key-checker'), toolReport(instance, 'st-unused-key-checker')]);
  }

  async function getQueryInfo(instance: Instance, tables: Table[], procedures: Procedure[]) {
    const url = `/qan-api/agents/${instance.Agent?.UUID}/cmd`;

    const data = {
      UUID: instance.UUID,
      Table: tables,
      Index: tables,
      Status: tables,
      Procedure: procedures,
    };

    const params = {
      AgentUUID: instance.Agent?.UUID,
      Service: 'query',
      Cmd: 'QueryInfo',
      Data: btoa(JSON.stringify(data))
    };

    return fetch(url, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(params)
    })
      .then(res => res.json())
      .then(res => {
        if (res === undefined || res?.['Error']) {
          console.log(`WARNING: failed to get query info for '${instance.Name}': `, res?.['Error']);
          return;
        }
        return JSON.parse(atob(res?.['Data'])) as QueryInfoResult;
      })
      .catch(e => {
        console.log(`WARNING: failed to get query info for '${instance.Name}': `, e);
        return;
      });
  }

  async function getExplain(instance: Instance, dbName: string, query: string, withExplain: string) {
    const url = `/qan-api/agents/${instance.Agent?.UUID}/cmd`;
    const data = {
      UUID: instance.UUID,
      Db: dbName,
      Query: query,
      Convert: true,  // agent will convert if not SELECT and MySQL <= 5.5 or >= 5.6 but no privs
      WithExplainRows: withExplain ? JSON.parse(withExplain) as ExplainRow[] : []
    };

    const params = {
      AgentUUID: instance.Agent?.UUID,
      Service: 'query',
      Cmd: 'Explain',
      Data: encodeBase64Utf8(JSON.stringify(data))
    };

    return fetch(url, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(params)
    })
      .then(res => res.json())
      .then(res => {
        if (res === undefined || res?.['Error']) {
          return res?.['Error'];
        }
        return JSON.parse(decodeBase64Utf8(res?.['Data']))?.['Classic'];
      })
      .catch(e => {
        console.log(`WARNING: failed to get explain for '${instance.Name}': `, e);
        return;
      });
  }

  async function downloadReport(originZip: JSZip|undefined, instance: Instance|undefined, delay: number, from: string, to: string, load: number) {
    if (!instance) {
      console.log('instance data is missing or not loaded yet');
      return;
    }

    console.log('generating the report...');

    const timeRange = rangeUtil.convertRawToRange({from: from, to: to});
    onChangeTimeRange({from: timeRange.from.valueOf(), to: timeRange.to.valueOf()})

    // scroll 1/5 at a time so the content gets rendered properly
    for (const i of [0, 0.2, 0.4, 0.6, 0.8, 1]) {
      window.scrollTo({
        top: i * document.documentElement.scrollHeight,
        behavior: 'smooth',
      });
      await new Promise<void>((resolve) => setTimeout(resolve, 1000));
    }

    let zip: any;
    if (originZip === undefined) {
      zip = new JSZip();
    } else {
      zip = originZip;
    }

    const tuningPromise = tuningReports(instance.Name, zip, delay);
    const queryPromise = queryReports([instance], timeRange, load);
    const toolPromise = toolReports(instance.Name);

    let [tReports, qReports, tlReports] = await Promise.all([tuningPromise, queryPromise, toolPromise]);
    qReports = qReports.filter((r)=>!(r.tables?.findIndex((t) => ['mysql', 'information_schema', 'performance_schema'].includes(t.Db)) >= 0));
    qReports.forEach(r=>{
      if (r.db !== undefined && r.tables?.length > 0 ) {
        r.tables.forEach(t => {
          if (t.Db === undefined || t.Db === '') t.Db = r.db;
        })
      }
    });

    const queryMap: { [key: string]: any } = {};
    for (const r of qReports) {
      let db = r.db;

      if (r.tables?.length > 0 || r.procedures?.length > 0) {
        const queryInfo = await getQueryInfo(instance, r.tables || [], r.procedures || []);
        const tables = r.tables?.filter(t => queryInfo?.Info?.[`${t.Db || queryInfo.GuessDB?.DB}.${t.Table}`] && queryInfo.Info[`${t.Db || queryInfo.GuessDB?.DB}.${t.Table}`].Type === DBObjectType.TypeDBTable);
        const views = r.tables?.filter(t => queryInfo?.Info?.[`${t.Db || queryInfo.GuessDB?.DB}.${t.Table}`] && queryInfo.Info[`${t.Db || queryInfo.GuessDB?.DB}.${t.Table}`].Type === DBObjectType.TypeDBView);
        const procedures = r.procedures || [];
        queryMap[r.checksum] = {
          'Tables': tables?.map(t => {
            const db = t.Db || queryInfo?.GuessDB?.DB
            return {
              'Db': db,
              'Table': t.Table,
              'Create': queryInfo?.Info?.[`${db}.${t.Table}`]?.Create,
              'Index': queryInfo?.Info?.[`${db}.${t.Table}`]?.Index
            };
          }),
          'Views': views?.map(v => {
            const db = v.Db || queryInfo?.GuessDB?.DB
            return {
              'Db': db,
              'Name': v.Table,
              'Create': queryInfo?.Info?.[`${db}.${v.Table}`]?.Create,
              'Index': queryInfo?.Info?.[`${db}.${v.Table}`]?.Index
            };
          }),
          'Prodecures': procedures?.map(p => {
            const db = p.DB || queryInfo?.GuessDB?.DB;
            return {
              'Db': db,
              'Name': p.Name,
              'Create': queryInfo?.Info?.[`${db}.${p.Name}`]?.Create,
              'Index': queryInfo?.Info?.[`${db}.${p.Name}`]?.Index
            }
          })
        }

        if ((r.db === undefined || r.db=== '') && queryInfo?.GuessDB?.DB !== undefined) {
          r.db = queryInfo?.GuessDB?.DB;
        }
      }

      if (!r.example) continue;

      const explain = await getExplain(instance, db, r.example, r.explain);
      if (!(r.checksum in queryMap)) { queryMap[r.checksum] = {} }
      queryMap[r.checksum] = {
        ...queryMap[r.checksum],
        'Query': r.example,
        'Explain': explain
      };
    }

    zip.file(`${instance.Name}/ss-logo.png`, ssLogo.split(',')[1], {base64: true});
    zip.file(`${instance.Name}/reference.odt`, refDoc.split(',')[1], {base64: true});
    zip.file(`${instance.Name}/filter.lua`, luaFilter);

    Object.keys(queryMap).forEach(k=>{
      zip.file(`${instance.Name}/${k}.json`, JSON.stringify(queryMap[k], undefined, 2));
    });

    Mustache.escape = function(text) {return text;};
    zip.file(
      `${instance.Name}/${instance.Name}.md`,
      Mustache.render(
        reportMD,
        {
          'instance': instance.Name,
          'tuning_reports': tReports.map((t, i)=>{ return {...t, delimiter: i % 2 == 1 || i === tReports.length-1 ? '\n\n\\newpage' : '\\'} }),
          'query_reports': qReports,
          'tool_reports': tlReports.filter(tl => tl.type),
          'images_func': function() {
            return `|${this.images.map(()=>'').join('|')}|\n|${this.images.map(()=>':---:').join('|')}|\n|${this.images.map((image: TuningReportImage)=>`![${image.filename}](${image.filename})`).join('|')}|`;
          },
          'abstract_func': function() {
            return escape(this.abstract);
          },
          'example_func': function() {
            return beautify.sql(this.example);
          },
          'percentage_func': function() {
            return humanize(this.percentage, 'percent');
          },
          'query_time_avg_func': function() {
            return humanize(this.query_time_avg, 'time');
          },
          'query_count_func': function() {
            return humanize(this.query_count, 'number');
          }
        }
      )
    );

    if (originZip === undefined) {
      zip.generateAsync({ type: 'blob' })
        .then(function (content: Blob) {
          // see FileSaver.js
          saveAs(content, `${instance.Name}.zip`);
        });
    }
  }

  async function downloadReportAll(delay: number, from: string, to: string, load: number) {
    if (!instances?.length) return;

    const zip = new JSZip();
    for (const instance of instances) {
      try {
        locationService.partial({
          'var-host': instance.Name,
        }, true);
        await new Promise<void>((resolve) => setTimeout(resolve, 1000));
        await downloadReport(zip, instance, delay, from, to, load);
      } catch(e) {
        console.log(`failed to generate report for '${instance.Name}': `, e);
      }
    }

    zip.generateAsync({ type: 'blob' })
      .then(function (content: Blob) {
        saveAs(content, 'ssm-report.zip');
      });
  }

  useEffect(() => {
    if (!options.report) return;

    (window as any).downloadReport = async ({delay = 5000, from = 'now-7d', to = 'now', load = 0.01} = {}) => {
      downloadReport(undefined, instances?.[0], delay, from, to, load);
    };

    (window as any).downloadReportAll = async ({delay = 5000, from = 'now-7d', to = 'now', load = 0.01} = {}) => {
      downloadReportAll(delay, from, to, load);
    };

    return () => {
      delete (window as any).downloadReport;
      delete (window as any).downloadReportAll;
    };
  }, [timeRange, instances, options, data]);

  return (
    <div ref={domRef} className={styles.containStrict}>
      <ScrollContainer minHeight="100%">
        <DangerouslySetHtmlContent
          allowRerender
          html={processed.content}
          className={cx('markdown-html', styles.markdownHtml)}
          data-testid="TextPanel-converted-content"
        />
      </ScrollContainer>
    </div>
  );
};

function processContent(options: Options, interpolate: InterpolateFunction): string {
  let { mode, content } = options;

  // Variables must be interpolated before content is converted to markdown so using variables
  // in URLs work properly
  content = interpolate(content, {}, options.code?.language === 'json' ? 'json' : 'html');

  if (!content) {
    return ' ';
  }

  switch (mode) {
    case TextMode.Code:
      break; // nothing
    case TextMode.HTML:
      content = textUtil.sanitizeTextPanelContent(content);
      break;
    case TextMode.Markdown:
    default:
      // default to markdown
      content = renderTextPanelMarkdown(content);
  }

  return content;
}

const getStyles = (theme: GrafanaTheme2) => ({
  codeEditorContainer: css({
    '.monaco-editor .margin, .monaco-editor-background': {
      backgroundColor: theme.colors.background.primary,
    },
  }),
  containStrict: css({
    contain: 'strict',
    height: '100%',
    display: 'flex',
  }),
  markdownHtml: css({
    height: '100%',
  }),
});

const generalTuningReport = async (instance: string, ts: TuningSetting, row: HTMLElement): Promise<TuningReport[]|undefined> => {
  const rowPanel = row.closest<HTMLElement>('div[id]');
  const graph = rowPanel?.nextElementSibling as HTMLElement;
  const current = graph?.nextElementSibling as HTMLElement;
  const proposed = current?.nextElementSibling as HTMLElement;

  if (!graph || !current || !proposed) return undefined;

  const extras: {[k: string]: any} = {};
  ts.legends && ts.legends.forEach(([k, v])=>{
    const legendTable = graph?.querySelector<HTMLElement>('[class$="-LegendRow"]')?.closest('table');
    const legendIdx = Array.from(legendTable?.querySelectorAll<HTMLTableCellElement>('tbody tr td:nth-child(1)') ?? []).findIndex(th=>th.innerText.trim()===k);
    const fieldIdx = Array.from(legendTable?.querySelectorAll<HTMLTableCellElement>('thead tr th') ?? []).findIndex(th=>th.innerText.trim()===v);
    const legendValue = legendTable?.querySelector<HTMLTableCellElement>(`tbody tr:nth-child(${legendIdx+1}) td:nth-child(${fieldIdx+1})`)?.innerText;
    extras[`${k} ${v}`] = legendValue;
  });

  const graphCanvas = await html2canvas(graph, {allowTaint: true, useCORS: true, backgroundColor: 'rgba(0, 0, 0, 0)'});

  const fixedName = ts.name.replaceAll('/', '_or_');
  const currentVal = (current.querySelector<HTMLElement>('[class$="-panel-content"]')?.innerText ?? '').trim();
  const proposedVal = (proposed.querySelector<HTMLElement>('[class$="-panel-content"]')?.innerText ?? '').trim();
  return [{
    title: ts.name,
    image: {
      filename: `${fixedName}.png`,
      dataURL: graphCanvas.toDataURL("image/png"),
    },
    current: currentVal,
    proposed: proposedVal,
    conclusion: ts.conclusion?.(instance, currentVal, proposedVal, extras)
  }]
}

const twinTuningReport = async (instance: string, ts: TuningSetting, row: HTMLElement): Promise<TuningReport[]|undefined> => {
  const rowPanel = row.closest<HTMLElement>('div[id]');
  const graph = rowPanel?.nextElementSibling as HTMLElement;
  const firstCurrent = graph?.nextElementSibling as HTMLElement;
  const firstProposed = firstCurrent?.nextElementSibling as HTMLElement;
  const secondCurrent = firstProposed?.nextElementSibling as HTMLElement;
  const secondProposed = secondCurrent?.nextElementSibling as HTMLElement;

  if (!graph || !firstCurrent || !firstProposed || !secondCurrent || !secondProposed) return undefined;

  const extras: {[k: string]: any} = {};
  ts.legends && ts.legends.forEach(([k, v])=>{
    const legendTable = graph?.querySelector<HTMLElement>('[class$="-LegendRow"]')?.closest('table');
    const legendIdx = Array.from(legendTable?.querySelectorAll<HTMLTableCellElement>('thead tr th') ?? []).findIndex(th=>th.innerText.trim()===v);
    const legendValue = legendTable?.querySelector<HTMLTableCellElement>(`tbody td:nth-child(${legendIdx})`)?.innerText;
    extras[`${k} ${v}`] = legendValue;
  });

  const graphCanvas = await html2canvas(graph, {allowTaint: true, useCORS: true, backgroundColor: 'rgba(0, 0, 0, 0)'});

  const [firstName, secondName] = ts.name.split('/');
  const firstCurrentVal = (firstCurrent.querySelector<HTMLElement>('[class$="-panel-content"]')?.innerText ?? '').trim();
  const firstProposedVal = (firstProposed.querySelector<HTMLElement>('[class$="-panel-content"]')?.innerText ?? '').trim();
  const secondCurrentVal = (secondCurrent.querySelector<HTMLElement>('[class$="-panel-content"]')?.innerText ?? '').trim();
  const secondProposedVal = (secondProposed.querySelector<HTMLElement>('[class$="-panel-content"]')?.innerText ?? '').trim();
  return [{
    title: firstName,
    image: {
      filename: `${firstName}.png`,
      dataURL: graphCanvas.toDataURL("image/png"),
    },
    current: firstCurrentVal,
    proposed: firstProposedVal,
    conclusion: ts.conclusion?.(instance, firstCurrentVal, firstProposedVal, {...extras, 'Name': firstName})
  }, {
    title: secondName,
    image: {
      filename: `${secondName}.png`,
      dataURL: graphCanvas.toDataURL("image/png"),
    },
    current: secondCurrentVal,
    proposed: secondProposedVal,
    conclusion: ts.conclusion?.(instance, secondCurrentVal, secondProposedVal, {...extras, 'Name': secondName})
  }]
}

function encodeBase64Utf8(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function decodeBase64Utf8(base64: string): string {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

function parseSize(input: string): number {
  const unitMultipliers: {[k: string]: number} = {
    b: 1,
    kb: 1e3,
    mb: 1e6,
    gb: 1e9,
    tb: 1e12,
    pb: 1e15,
    kib: 1024,
    mib: 1024 ** 2,
    gib: 1024 ** 3,
    tib: 1024 ** 4,
    pib: 1024 ** 5,
  };

  const match = input?.trim().match(/^([+-]?(?:\d+\.?\d*|\.\d+))\s*([a-z]+)?$/i);
  if (!match) {
    return Number(input);
  }

  const value = parseFloat(match[1]);
  const unit = (match[2] ?? "b").toLowerCase();
  const multiplier = unitMultipliers[unit];

  if (multiplier === undefined) {
    return Number(input);
  }

  return Math.round(value * multiplier);
}

const tableDefCacheConclusion = (instance: string, current: string, proposed: string, extras: {[k: string]: any}): string => {
  if (isNaN(Number(current)) || isNaN(Number(proposed)) || Number(current) >= Number(proposed)) return '';
  return `There are ${extras['Count Last']} tables in ${instance}. As a first pass estimate, \`table_definition_cache\` should be set a little larger than the number of tables in the database (higher in order to also be able to accommodate temporary tables). Proposed value to set \`table_definition_cache\` to is ${proposed}.`
}

const tableOpenCacheConclusion = (instance: string, current: string, proposed: string, extras: {[k: string]: any}): string => {
  if (isNaN(Number(current)) || isNaN(Number(proposed)) || Number(current) === Number(proposed)) return '';
  return `\`table_open_cache\` is too ${Number(current) < Number(proposed) ? 'close' : 'far'} from the configured maximum, which suggests it is ${Number(current) < Number(proposed) ? 'underspecified' : 'overspecified'}. The proposed value to set it to is ${proposed}.`
}

const innodbLogFileSizeConclusion = (instance: string, current: string, proposed: string, extras: {[k: string]: any}): string => {
  const currentVal = parseSize(current);
  const proposedVal = parseSize(proposed);
  if (isNaN(currentVal) || isNaN(proposedVal) || currentVal === proposedVal) return '';
  return `Redo log fill is ${currentVal < proposedVal ? 'reaching too high' : 'not getting near the redo log size'}. This suggests that the redo log is ${currentVal < proposedVal ? 'underspecified' : 'overspecified'}. Proposed value to set it to is ${proposed}`
}

const innodbIOCapConclusion = (instance: string, current: string, proposed: string, extras: {[k: string]: any}): string => {
  if (isNaN(Number(current)) || isNaN(Number(proposed)) || Number(current) === Number(proposed)) return '';

  if (extras['Name'] === 'innodb_io_capacity_max') {
    return `Extrapolated peak disk I/O capacity is significantly ${Number(current) < Number(proposed) ? 'higher' : 'lower'} than the configured I/O capacity estimate. It looks like the storage subsystem can manage between ${extras['Max Disk I/O Min']} and ${extras['Max Disk I/O Max']} iops. The proposed value innodb_io_capacity_max is ${proposed}.`
  } else if (extras['Name'] === 'innodb_io_capacity') {
    return `The current value configured for innodb_io_capacity looks like too ${Number(current) < Number(proposed) ? 'low' : 'high'} a fraction of peak disk I/O capacity extrapolated. For most workloads between half and two thirds of the extrapolated peak disk I/O capacity is optimal, which in this case is a proposed value of ${proposed} iops.`
  }

  return '';
}

const innodbReadIOThConclusion = (instance: string, current: string, proposed: string, extras: {[k: string]: any}): string => {
  if (isNaN(Number(current)) || isNaN(Number(proposed)) || Number(current) === Number(proposed)) return '';
  if (Number(current) < Number(proposed)) {
    return `The server workload results in queued reads some of the time, which suggests that there are too few read I/O threads configured. The proposed adjustment is to double innodb_read_io_threads to ${proposed}.`
  } else if (Number(current) > Number(proposed)) {
    return `The server workload doesn't result in queued reads at all, which suggests that there may be unnecessarily many read I/O threads configured. The proposed adjustment is to halve innodb_read_io_threads to ${proposed}.`;
  }
  return '';
}

const innodbWriteIOThConclusion = (instance: string, current: string, proposed: string, extras: {[k: string]: any}): string => {
  if (isNaN(Number(current)) || isNaN(Number(proposed)) || Number(current) === Number(proposed)) return '';
  if (Number(current) < Number(proposed)) {
    return `The server workload results in queued writes some of the time, which suggests that there are too few write I/O threads configured. The proposed adjustment is to double innodb_write_io_threads to ${proposed}.`
  } else if (Number(current) > Number(proposed)) {
    return `The server workload doesn't result in queued writes at all, which suggests that there may be unnecessarily many write I/O threads configured. The proposed adjustment is to halve innodb_write_io_threads to ${proposed}.`;
  }
  return '';
}

const threadCacheSizeConclusion = (instance: string, current: string, proposed: string, extras: {[k: string]: any}): string => {
  if (isNaN(Number(current)) || isNaN(Number(proposed)) || Number(current) === Number(proposed)) return '';
  return `Thread cache looks ${Number(current) < Number(proposed) ? 'underspecified' : 'overspecified'}, the gap between minimum and maximum threads per time bucket is a significantly ${Number(current) < Number(proposed) ? 'higher' : 'lower'} than the configured thread_cache_size. Recommend adjusting it to ${proposed}.`
}

const innodbBufPoolSizeConclusion = (instance: string, current: string, proposed: string, extras: {[k: string]: any}): string => {
  const indexSize = parseSize(extras['Index Size Last']);
  const ramSize = parseSize(extras['RAM Last']);
  const currentVal = parseSize(current);
  const proposedVal = parseSize(proposed);

  if (isNaN(currentVal) || isNaN(proposedVal) || isNaN(indexSize) || isNaN(ramSize)) return '';

  if (indexSize <= currentVal && currentVal <= (indexSize * 1.2)) {
    return 'Buffer pool size looks reasonably optimal for the data set.';
  } else if (currentVal > (ramSize * 0.8)) {
    return `Buffer pool size looks too large for the server memory size, which can result in out-of-memory errors.`;
  } else if (indexSize > currentVal) {
    return `Buffer pool looks underspecified for the data set.`;
  }
  return '';
}

const keyBufSizeConclusion = (instance: string, current: string, proposed: string, extras: {[k: string]: any}): string => {
  const indexSize = parseSize(extras['Index Size Last']);
  const currentVal = parseSize(current);
  const proposedVal = parseSize(proposed);

  if (isNaN(currentVal) || isNaN(proposedVal) || isNaN(indexSize)) return '';

  if (indexSize === 0) {
    return 'There are no non-system MyISAM tables, so this can be safely reduced to 1 MiB.';
  } else {
    return 'key_buffer_size should be sized to accommodate all MyISAM indexes. Propose setting this to [proposed]. It is worth noting that use of MyISAM is sub-optimal for most workloads, so it is worth verifying if there is an overwhelming reason for using it on this system.';
  }
}