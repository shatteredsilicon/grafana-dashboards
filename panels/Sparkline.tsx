import React, { useEffect, useRef, useState } from 'react';
import * as d3 from 'd3';
import * as moment from 'moment';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { useStyles2 } from '@grafana/ui';
import { humanize } from './utils';

export interface SparklineData {
  [key: string]: any;
}

export interface SparklineProps {
  width: number;
  height: number;
  xkey: string;
  ykey: string;
  data: SparklineData[];
  measurement: string;
}

interface ParsedPoint {
  raw: SparklineData;
  moment: moment.Moment;
  date: Date;
  ts: number;
  y: number;
}

const getStyles = (_: GrafanaTheme2, width: number, height: number) => {
  return {
    scalingSVGContainer: css`
      position: relative;
      height: ${height}px;
      width: ${width}px;
      min-width: ${width}px;
      flex-shrink: 0;
      padding: 0;
    `,
    svgWrapper: css`
      position: relative;
      height: ${height}px;
      width: ${width}px;
    `,
    tooltip: css`
      position: absolute;
      top: ${height}px;
      left: 0;
      font-size: 0.7em;
      padding: 1px 5px;
      white-space: pre;
      color: black;
      background: #f0f0f0;
      box-shadow: 1px 1px 1px 1px #afafaf;
      border-radius: 1px;
      z-index: 99;
      text-align: left;
      pointer-events: none;
    `,
    scalingSVG: css`
      cursor: crosshair;
      display: block;
      position: absolute;
      height: ${height}px;
      width: ${width}px;
      left: 0;
      top: 0;
    `,
    line: css`
      fill: none;
      stroke: #D9721F;
      stroke-width: 1px;
    `,
    area: css`
      fill: #D9721F;
      stroke: none;
      opacity: 0.1;
    `,
    xAxis: css`
      fill: none;
      stroke: #D9721F;
      stroke-width: 1px;
      stroke-opacity: 0.1;
    `,
    circle: css`
      fill: white;
      stroke: #D9721F;
      stroke-width: 1px;
    `,
    focus: css`
      pointer-events: none;
    `,
    focusLine: css`
      fill: none;
      stroke: #D9721F;
      stroke-width: 0.5px;
    `,
    focusCircle: css`
      fill: #D9721F;
    `,
    overlay: css`
      fill: transparent;
      stroke: none;
      pointer-events: all;
    `,
  };
};

export const Sparkline: React.FC<SparklineProps> = (props) => {
  const ref = useRef<HTMLDivElement | null>(null);
  const styles = useStyles2(getStyles, props.width, props.height);

  const [tooltip, setTooltip] = useState<string>();
  const [isHovered, setIsHovered] = useState(false);

  useEffect(() => {
    const container = ref.current;
    if (!container) {
      return;
    }

    const chart = d3.select(container);
    chart.selectAll('*').remove();

    if (!props.data || props.data.length === 0) {
      setTooltip(undefined);
      setIsHovered(false);
      return;
    }

    const parsedData: ParsedPoint[] = props.data
      .map((d) => {
        const m = moment.utc(d[props.xkey]);
        const rawY = d[props.ykey];
        const numY = rawY === undefined || rawY === null ? 0 : Number(rawY);
        return {
          raw: d,
          moment: m,
          date: m.toDate(),
          ts: m.valueOf(),
          y: Number.isFinite(numY) ? numY : 0,
        };
      })
      .filter((d) => d.moment.isValid());

    if (parsedData.length === 0) {
      setTooltip(undefined);
      setIsHovered(false);
      return;
    }

    const svg = chart
      .append('svg')
      .attr('height', props.height)
      .attr('width', props.width)
      .attr('class', styles.scalingSVG)
      .attr('preserveAspectRatio', 'none')
      .attr('viewBox', `-1 0 ${props.width + 2} ${props.height}`);

    const chartHeight = Math.max(props.height - 5, 1);
    const measuredWidth = Math.floor(svg.node()!.getBoundingClientRect().width);
    const width = measuredWidth > 0 ? measuredWidth : props.width;
    svg.attr('width', width).attr('viewBox', `-1 0 ${width + 2} ${props.height}`);

    const xExtent = d3.extent(parsedData, (d) => d.date);
    if (!xExtent[0] || !xExtent[1]) {
      return;
    }
    const xDomain: [Date, Date] = [xExtent[0], xExtent[1]];

    const xScale = d3.scaleTime().range([2, width - 2]).domain(xDomain);

    const yExtent = d3.extent(parsedData, (d) => d.y);
    const yMin = yExtent[0] ?? 0;
    const yMax = yExtent[1] ?? 0;

    const yScale = d3.scaleLinear().range([chartHeight, 2]).domain([yMin, yMax]).clamp(true);

    const svgLine = d3
      .line<ParsedPoint>()
      .defined((d) => !d.raw['NoData'])
      .x((d) => xScale(d.date))
      .y((d) => yScale(d.y));

    const svgArea = d3
      .area<ParsedPoint>()
      .defined((d) => !d.raw['NoData'])
      .x((d) => xScale(d.date))
      .y0((d) => yScale(d.y))
      .y1(chartHeight - 1);

    const g = svg.append('g').attr('transform', 'translate(0, 0)');

    g.append('path').datum(parsedData).attr('class', styles.area).attr('d', svgArea);

    g.append('path').datum(parsedData).attr('class', styles.line).attr('d', svgLine);

    g.append('line')
      .attr('x1', width + 20)
      .attr('y1', chartHeight)
      .attr('x2', 0)
      .attr('y2', chartHeight)
      .attr('class', styles.xAxis);

    const focus = g.append('g').attr('class', styles.focus).style('display', 'none');

    const focusLine = focus.append('line').attr('class', styles.focusLine);

    const focusCircle = focus
      .append('circle')
      .attr('r', 1.5)
      .attr('class', `${styles.circle} ${styles.focusCircle}`);

    const rect = g
      .append('rect')
      .attr('class', styles.overlay)
      .attr('x', -1)
      .attr('y', 0)
      .attr('width', width + 2)
      .attr('height', props.height)
      .on('mouseenter', () => {
        focus.style('display', null);
        setIsHovered(true);
      })
      .on('mouseleave', () => {
        focus.style('display', 'none');
        setIsHovered(false);
      });

    rect.on('mousemove', (event: MouseEvent) => {
      const svgNode = svg.node();
      if (!svgNode) {
        return;
      }

      const svgRect = svgNode.getBoundingClientRect();
      if (svgRect.width <= 0) {
        return;
      }

      const viewBox = svgNode.viewBox.baseVal;
      const pointerX =
        viewBox && viewBox.width > 0
          ? ((event.clientX - svgRect.left) / svgRect.width) * viewBox.width + viewBox.x
          : event.clientX - svgRect.left;
      const clampedX = Math.min(Math.max(pointerX, 2), width - 2);
      const mouseTs = xScale.invert(clampedX).getTime();

      let nearest = parsedData[0];
      let minDiff = Math.abs(nearest.ts - mouseTs);
      for (let i = 1; i < parsedData.length; i++) {
        const diff = Math.abs(parsedData[i].ts - mouseTs);
        if (diff < minDiff) {
          minDiff = diff;
          nearest = parsedData[i];
        }
      }

      const x = xScale(nearest.date);
      const y = yScale(nearest.y);

      focus.style('display', null);
      focusCircle.attr('cx', x).attr('cy', y);
      focusLine
        .attr('x1', x)
        .attr('y1', yMin === yMax ? chartHeight : yScale(yMin))
        .attr('x2', x)
        .attr('y2', yMin === yMax ? 2 : yScale(yMax));

      const load = humanize(nearest.y, props.measurement);
      const dateToShow = nearest.moment.toLocaleString();
      setTooltip(nearest.raw['NoData'] ? `No data at ${dateToShow}` : `${load} at ${dateToShow}`);
      setIsHovered(true);
    });

    return () => {
      chart.selectAll('*').remove();
    };
  }, [props.data, props.width, props.height, props.xkey, props.ykey, props.measurement, styles]);

  return (
    <div className={styles.scalingSVGContainer}>
      <div ref={ref} className={styles.svgWrapper} />
      {isHovered && tooltip && <div className={styles.tooltip}>{tooltip}</div>}
    </div>
  );
};