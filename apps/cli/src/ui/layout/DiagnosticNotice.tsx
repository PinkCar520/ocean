import React from 'react';
import { Text } from 'ink';
import { diagnosticPaths } from '../../observability/diagnosticPaths.js';
import { stringWidth } from '../markdown/format.js';
import { cliColors } from '../design/tokens.js';

export function DiagnosticNotice({rows, columns}: {rows:number; columns:number}) {
  const notices = diagnosticPaths();
  if (!notices) return null;
  const lines = notices.split('\n').reduce(
    (n, line) => n + Math.ceil(stringWidth(line) / Math.max(1, columns)), 0);
  if (rows >= 20 && lines <= 4) return <Text wrap="wrap">{notices}</Text>;
  const label = notices.includes('[Sensitive diagnostics]')
    ? '/debug paths · Sensitive diagnostics · Review before sharing'
    : '/debug paths · Diagnostics';
  return <Text wrap="truncate-end" color={cliColors.warning}>{label}</Text>;
}
