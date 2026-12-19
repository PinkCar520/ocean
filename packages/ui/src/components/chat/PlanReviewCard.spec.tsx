import { renderToStaticMarkup } from 'react-dom/server';
import { it, expect, vi } from 'vitest';
import { PlanReviewCard } from './PlanReviewCard';
import zh from '../../locales/zh.json';

it('renders the exact proposal as inert text, separate from permission approval', () => {
  const t = (key:string) => zh.chat.plan_review[key.split('.').at(-1) as keyof typeof zh.chat.plan_review];
  const html = renderToStaticMarkup(<PlanReviewCard plan={{text:'<script>bad()</script>',digest:'x'}} t={t} submit={vi.fn()}/>);
  expect(html).toContain('&lt;script&gt;bad()&lt;/script&gt;');
  for (const label of ['批准并自动执行','批准，逐个审批','要求修改','取消任务']) expect(html).toContain(label);
});
