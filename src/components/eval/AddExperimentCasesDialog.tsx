/*
 * Copyright (c) 2026 Huawei Technologies Co., Ltd.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

'use client';

// 往已建实验追加 case 的弹窗（实验详情页入口）。
//
// 与建实验向导第 ②③ 步同源但更紧凑：同一个 /api/experiments/traces 分页列 trace，
// 勾选后可就地标注预期输出，提交打 POST /api/experiments/[id]/cases。
// 不重做第 ④ 步评估器门控——追加的 case 走实验既定的评估器，所以这里把"缺预期输出会
// 让依赖预期输出的评估器不记分"作为前置提示直接摆出来。
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';

import { apiFetch } from '@/lib/client/api';
import { frozenAppendCandidates, frozenAppendPayload, readFrozenAppendDataset } from '@/lib/client/versioned-append-cases';

interface TraceItem {
  id: string;
  taskId: string | null;
  query: string | null;
  finalResult: string | null;
  timestamp: string;
  ok: boolean;
}

interface PickedCase {
  executionId: string;
  taskId: string | null;
  input: string;
  actualOutput: string;
  referenceOutput: string | null;
  datasetCaseId?: string;
}

const PAGE_SIZE = 8;

const OVERLAY: React.CSSProperties = {
  position: 'fixed', inset: 0, background: 'rgba(0,0,0,.45)', zIndex: 220,
  display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24,
};
const MODAL: React.CSSProperties = {
  width: 880, maxWidth: '94vw', maxHeight: '88vh', display: 'flex', flexDirection: 'column',
  background: 'var(--background)', border: '1px solid var(--border)', borderRadius: 14,
  boxShadow: '0 24px 80px rgba(0,0,0,.35)', overflow: 'hidden',
};
const TH: React.CSSProperties = {
  textAlign: 'left', fontSize: 10.5, fontWeight: 600, color: 'var(--foreground-muted)',
  padding: '8px 10px', borderBottom: '1px solid var(--border)',
  background: 'var(--background-secondary)', whiteSpace: 'nowrap',
};
const TD: React.CSSProperties = {
  padding: '8px 10px', fontSize: 12, color: 'var(--foreground-secondary)',
  borderBottom: '1px solid var(--border)', verticalAlign: 'top',
};
const BTN: React.CSSProperties = {
  fontSize: 12, padding: '5px 14px', borderRadius: 7, fontWeight: 600,
  border: '1px solid var(--border)', background: 'var(--card-bg)',
  color: 'var(--foreground)', cursor: 'pointer', whiteSpace: 'nowrap',
};
const BTN_PRIMARY: React.CSSProperties = {
  ...BTN, background: 'var(--accent)', color: '#fff', borderColor: 'transparent',
};

function truncate(text: string | null | undefined, max: number): string {
  const t = (text || '').replace(/\s+/g, ' ').trim();
  if (!t) return '—';
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

/**
 * 由父组件**条件挂载**（`{open && <AddExperimentCasesDialog …/>}`）而不是靠 open 属性内部
 * 早退——每次打开都是全新实例，勾选/标注/分页状态天然重置，不需要在 effect 里同步 setState。
 */
export function AddExperimentCasesDialog({
  onClose,
  onAdded,
  experimentId,
  agentName,
  agentLabel,
  user,
  needsReference,
  needsDatasetInput,
  configSnapshot,
}: {
  onClose: () => void;
  onAdded: (msg: string) => void;
  experimentId: string;
  agentName: string;
  agentLabel?: string;
  user: string;
  /** 实验里是否含依赖预期输出的评估器——决定要不要提示补标注 */
  needsReference: boolean;
  needsDatasetInput: boolean;
  configSnapshot?: unknown;
}) {
  const frozenDataset = useMemo(() => readFrozenAppendDataset(configSnapshot), [configSnapshot]);
  const [traces, setTraces] = useState<TraceItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [picked, setPicked] = useState<Map<string, PickedCase>>(new Map());
  const [expanded, setExpanded] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const traceRequestIdRef = useRef(0);

  const load = useCallback(async (p: number) => {
    if (!user || !agentName) return;
    const requestId = ++traceRequestIdRef.current;
    setLoading(true);
    setError('');
    try {
      const res = await apiFetch(
        `/api/experiments/traces?user=${encodeURIComponent(user)}&agent=${encodeURIComponent(agentName)}&page=${p}&pageSize=${PAGE_SIZE}`,
      );
      const data = await res.json();
      if (traceRequestIdRef.current !== requestId) return;
      if (!res.ok) throw new Error(typeof data?.error === 'string' ? data.error : '加载 Trace 失败，请稍后重试');
      setTraces(Array.isArray(data?.items) ? data.items : []);
      setTotal(Number(data?.total) || 0);
      setPage(p);
    } catch (error) {
      if (traceRequestIdRef.current !== requestId) return;
      setTraces([]);
      setTotal(0);
      setError(error instanceof Error ? error.message : '加载 Trace 失败，请稍后重试');
    } finally {
      if (traceRequestIdRef.current === requestId) setLoading(false);
    }
  }, [user, agentName]);

  // 挂载即拉第 1 页（组件是每次打开新建的，列表永远是新的）
  useEffect(() => {
    const timer = window.setTimeout(() => void load(1), 0);
    return () => {
      window.clearTimeout(timer);
      traceRequestIdRef.current += 1;
    };
  }, [load]);

  const toggle = (t: TraceItem) => {
    const candidates = frozenDataset ? frozenAppendCandidates(frozenDataset, t.query || '') : [];
    if (frozenDataset && !candidates.length) return;
    const source = candidates.length === 1 ? candidates[0] : undefined;
    setPicked((prev) => {
      const next = new Map(prev);
      if (next.has(t.id)) next.delete(t.id);
      else next.set(t.id, {
        executionId: t.id,
        taskId: t.taskId,
        input: t.query || '',
        actualOutput: t.finalResult || '',
        referenceOutput: source?.expectedOutput ?? null,
        ...(source ? { datasetCaseId: source.id } : {}),
      });
      return next;
    });
  };

  const selectSource = (executionId: string, datasetCaseId: string) => {
    const source = frozenDataset?.cases.find((c) => c.id === datasetCaseId);
    setPicked((prev) => {
      const next = new Map(prev);
      const selected = next.get(executionId);
      if (selected) next.set(executionId, { ...selected, datasetCaseId: source?.id, referenceOutput: source?.expectedOutput ?? null });
      return next;
    });
  };

  const setReference = (executionId: string, value: string) => {
    setPicked((prev) => {
      const next = new Map(prev);
      const c = next.get(executionId);
      if (c) next.set(executionId, { ...c, referenceOutput: value.trim() ? value : null });
      return next;
    });
  };

  const pickedList = useMemo(() => Array.from(picked.values()), [picked]);
  const unannotated = pickedList.filter((c) => !c.referenceOutput).length;
  const cannotSubmit = !pickedList.length || submitting || !!frozenDataset?.error || !!(frozenDataset && pickedList.some((c) => !c.datasetCaseId));
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const submit = useCallback(async () => {
    if (cannotSubmit) return;
    setSubmitting(true);
    setError('');
    try {
      const res = await apiFetch(`/api/experiments/${encodeURIComponent(experimentId)}/cases`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user, cases: frozenDataset ? pickedList.map((c) => frozenAppendPayload(frozenDataset, c)) : pickedList }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(String(data?.error || '新增 case 失败'));
      const parts = [`新增 ${data.added} 条 case`];
      if (data.reused > 0) parts.push(`${data.reused} 条已在本实验中（复用，未重复建）`);
      if (data.evaluating) parts.push('评测已在后台执行');
      onAdded(`${parts.join('，')}。`);
      onClose();
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : '新增 case 失败');
    } finally {
      setSubmitting(false);
    }
  }, [pickedList, cannotSubmit, frozenDataset, experimentId, user, onAdded, onClose]);

  return (
    <div style={OVERLAY} onClick={onClose}>
      <div style={MODAL} onClick={(e) => e.stopPropagation()}>
        {/* 头 */}
        <div style={{
          padding: '14px 18px', borderBottom: '1px solid var(--border)',
          display: 'flex', alignItems: 'center', gap: 10,
        }}>
          <span style={{ fontSize: 14, fontWeight: 600 }}>新增 Case</span>
          <span style={{ fontSize: 11.5, color: 'var(--foreground-muted)' }}>
            Agent「{agentLabel || agentName || '—'}」的 trace · 共 {total} 条
          </span>
          <span style={{ flex: 1 }} />
          <button onClick={onClose} style={{
            ...BTN, padding: '3px 9px', fontSize: 14, lineHeight: 1, border: 'none',
            background: 'none', color: 'var(--foreground-muted)',
          }}>✕</button>
        </div>

        {/* 说明：追加的 case 走实验既定评估器，不重做门控 */}
        <div style={{
          padding: '9px 18px', borderBottom: '1px solid var(--border)',
          fontSize: 11.5, lineHeight: 1.65, color: 'var(--foreground-secondary)',
          background: 'var(--background-secondary)',
        }}>
          新增的 case 按<b>本实验已配置的评估器</b>评测，提交后立即在后台执行。
          {!frozenDataset && needsReference && (
            <>
              {' '}本实验含<b>依赖预期输出</b>的评估器——未标注预期输出的 case，该评估器会判为不记分，
              请在下方勾选后展开补标注。
            </>
          )}
          {!frozenDataset && needsDatasetInput && (
            <>
              {' '}本实验含<b>依赖数据集输入</b>的评估器——通过该弹窗直接追加的 case 没有数据集输入快照，
              该评估器会显示为不适用且不计分。
            </>
          )}
        </div>

        {frozenDataset && (
          <div style={{ padding: '9px 18px', fontSize: 12, lineHeight: 1.65, borderBottom: '1px solid var(--border)' }}>
            {frozenDataset.error || <>
              仅追加 <Link href={`/dataset/${encodeURIComponent(frozenDataset.businessId)}?version=${encodeURIComponent(frozenDataset.versionId)}`}>{frozenDataset.name} · v{frozenDataset.version}</Link> 已有 Case，按首轮输入匹配。
              预期答案和逐轮规则沿用该版本；修改答案仅影响本次实验。新增题目请先发布评测集新版本，再创建实验。
            </>}
          </div>
        )}

        {/* trace 列表 */}
        <div style={{ flex: 1, overflowY: 'auto' }}>
          {!agentName ? (
            <div style={{ padding: 28, textAlign: 'center', fontSize: 12, color: 'var(--foreground-muted)' }}>
              本实验未绑定 Agent，无法按 Agent 列出 trace
            </div>
          ) : loading ? (
            <div style={{ padding: 28, textAlign: 'center', fontSize: 12, color: 'var(--foreground-muted)' }}>加载中…</div>
          ) : traces.length === 0 ? (
            <div style={{ padding: 28, textAlign: 'center', fontSize: 12, color: 'var(--foreground-muted)' }}>
              {error ? 'Trace 加载失败，请查看下方提示' : '该 Agent 暂无可选 trace'}
            </div>
          ) : (
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr>
                  <th style={{ ...TH, width: 38 }} />
                  <th style={TH}>任务输入</th>
                  {frozenDataset && <th style={TH}>固定版本 Case</th>}
                  <th style={{ ...TH, width: 240 }}>实际输出</th>
                  <th style={{ ...TH, width: 140 }}>时间</th>
                </tr>
              </thead>
              <tbody>
                {traces.map((t) => {
                  const sel = picked.get(t.id);
                  const open = expanded === t.id;
                  const candidates = frozenDataset ? frozenAppendCandidates(frozenDataset, t.query || '') : [];
                  const selectable = !frozenDataset || candidates.length > 0;
                  return (
                    <Fragment key={t.id}>
                      <tr
                        onClick={() => toggle(t)}
                        style={{ cursor: selectable ? 'pointer' : 'default', opacity: selectable ? 1 : 0.55, background: sel ? 'var(--primary-subtle)' : undefined }}
                      >
                        <td style={{ ...TD, textAlign: 'center' }}>
                          <input type="checkbox" checked={!!sel} disabled={!selectable} readOnly style={{ pointerEvents: 'none' }} />
                        </td>
                        <td style={{ ...TD, color: 'var(--foreground)' }}>{truncate(t.query, 90)}</td>
                        {frozenDataset && <td style={TD}>{candidates.length === 1 ? truncate(candidates[0].input, 32) : candidates.length > 1 ? `${candidates.length} 个同输入 Case，勾选后指定` : '不属于本实验固定版本'}</td>}
                        <td style={TD}>{truncate(t.finalResult, 60)}</td>
                        <td style={{ ...TD, whiteSpace: 'nowrap', fontSize: 11 }}>
                          {new Date(t.timestamp).toLocaleString('zh-CN', { hour12: false })}
                        </td>
                      </tr>
                      {sel && (
                        <tr>
                          <td style={{ ...TD, borderBottom: '1px solid var(--border)' }} />
                          <td colSpan={frozenDataset ? 4 : 3} style={{ ...TD, borderBottom: '1px solid var(--border)' }}>
                            {frozenDataset && <div style={{ marginBottom: 8 }}>
                              <label>关联 Case：<select aria-label="固定版本 Case" value={sel.datasetCaseId || ''} onChange={(e) => selectSource(t.id, e.target.value)} style={{ ...BTN, maxWidth: '100%' }}>
                                <option value="">请选择对应 Case</option>
                                {candidates.map((c) => <option key={c.id} value={c.id}>{c.input} · {c.id}</option>)}
                              </select></label>
                              {!sel.datasetCaseId && <span style={{ marginLeft: 8, color: 'var(--error)' }}>同输入有多个 Case，请明确选择</span>}
                            </div>}
                            {open ? (
                              <>
                                <div style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--foreground-muted)', marginBottom: 5 }}>
                                  预期输出{frozenDataset ? '（仅本次实验覆盖）' : '（可选）'}
                                </div>
                                <textarea
                                  autoFocus
                                  value={sel.referenceOutput ?? ''}
                                  onChange={(e) => setReference(t.id, e.target.value)}
                                  placeholder="这条 case 的预期输出——相关评估器据此打分"
                                  style={{
                                    width: '100%', minHeight: 64, padding: '7px 9px', fontSize: 12,
                                    lineHeight: 1.6, borderRadius: 7, border: '1px solid var(--input-border)',
                                    background: 'var(--input-bg)', color: 'var(--foreground)',
                                    outline: 'none', resize: 'vertical', fontFamily: 'inherit',
                                    boxSizing: 'border-box',
                                  }}
                                />
                                <button
                                  onClick={() => setExpanded(null)}
                                  style={{ ...BTN, marginTop: 6, padding: '3px 10px', fontSize: 11 }}
                                >
                                  收起
                                </button>
                              </>
                            ) : (
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                <span style={{ fontSize: 11.5, color: sel.referenceOutput ? 'var(--foreground)' : 'var(--foreground-muted)' }}>
                                  预期输出：{sel.referenceOutput ? truncate(sel.referenceOutput, 70) : '未标注'}
                                </span>
                                <button
                                  onClick={() => setExpanded(t.id)}
                                  style={{ ...BTN, padding: '3px 10px', fontSize: 11 }}
                                >
                                  {sel.referenceOutput ? '修改' : '标注'}
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {/* 底：分页 + 提交 */}
        <div style={{
          padding: '11px 18px', borderTop: '1px solid var(--border)',
          display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap',
        }}>
          <button onClick={() => load(Math.max(1, page - 1))} disabled={page <= 1 || loading} style={{
            ...BTN, padding: '3px 10px', fontSize: 11, opacity: page <= 1 ? 0.5 : 1,
          }}>上一页</button>
          <span style={{ fontSize: 11, color: 'var(--foreground-muted)' }}>{page} / {totalPages}</span>
          <button onClick={() => load(Math.min(totalPages, page + 1))} disabled={page >= totalPages || loading} style={{
            ...BTN, padding: '3px 10px', fontSize: 11, opacity: page >= totalPages ? 0.5 : 1,
          }}>下一页</button>

          <span style={{ flex: 1 }} />

          {error && <span role="alert" style={{ fontSize: 11.5, color: 'var(--error)' }}>{error}</span>}
          <span style={{ fontSize: 11.5, color: 'var(--foreground-muted)' }}>
            已选 {pickedList.length} 条
            {needsReference && unannotated > 0 && ` · ${unannotated} 条未标注预期输出`}
          </span>
          <button onClick={onClose} style={BTN}>取消</button>
          <button
            onClick={submit}
            disabled={cannotSubmit}
            style={{
              ...BTN_PRIMARY,
              opacity: cannotSubmit ? 0.5 : 1,
              cursor: cannotSubmit ? 'default' : 'pointer',
            }}
          >
            {submitting ? '提交中…' : `新增并评测 ${pickedList.length || ''}`}
          </button>
        </div>
      </div>
    </div>
  );
}
