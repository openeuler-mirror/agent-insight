"""Explain skipped SQLite rows from a migration report, without connecting to either database."""
import argparse
from collections import Counter, defaultdict
import json
from pathlib import Path


HISTORY = '按原语义留在旧库'
MODEL = '当前原生模型无法原样导入'
EVIDENCE = '需要补齐源数据或核实关联'
IDENTITY = '需要核对代理或设备身份'
CONVERSION = '脚本尚未实现或验证对应转换'
REVIEW = '需查看原始原因进一步判断'

REASONS = {
    'no-verified-business-record-for-identity': (EVIDENCE, '目标尚未建登录账号，且此次没有成功回读该身份的业务记录。'),
    'system-dataset-no-eligible-owner': (EVIDENCE, '系统公开题集没有可确认的目标私有归属，保留题面和用例在原库。'),
    'disabled-account-cannot-reserve-login': (EVIDENCE, '尚未初始化的目标项目无法同时保留禁用登录状态和未来管理员登录名。'),
    'ambiguous-or-invalid-account-name': (EVIDENCE, '旧登录名不符合平台规范、规范化后重名，或目标账号改名后与另一个旧账号的归属冲突。'),
    'existing-dataset-content-differs': (EVIDENCE, '同一目标数据集已有不同内容，保留目标修订。'),
    'historical-dispatch-queue-not-replayed': (HISTORY, '旧 Benchmark 投递队列。写成新待办可能导致任务重新投递。'),
    'historical-device-command-not-replayed': (HISTORY, '旧设备命令属于原投递历史，迁入在线队列可能重复下发。'),
    'legacy-endpoint-resolution-cache-not-copied': (HISTORY, '协作事件两端的旧解析缓存。新版按事件、绑定和 Trace 解析。'),
    'source experiment was deleted': (HISTORY, '实验在源库已删除，保持该删除状态，关联用例及结果随父实验跳过。'),
    'legacy-device-authorization-not-transferred': (HISTORY, '旧设备凭据和安装令牌保留原授权状态，设备需要在新版重新注册。'),
    'historical-cancellation-not-reissued': (HISTORY, '旧取消记录属于历史操作，写入新版取消队列可能再次取消任务。'),
    'legacy-worker-liveness-not-transferred': (HISTORY, '旧工作进程的心跳、占用槽位和库存只能说明当时的状态。'),
    'source-operation-receipt-not-reused': (HISTORY, '旧操作的去重回执仅在原实例和原时钟范围内有效。'),
    'native-generic-benchmark-cannot-preserve-source-state-running': (MODEL, '原生实验仍为 running。新版缺少冻结该状态的历史导入方式，直接写入可能让调度器接手旧任务。'),
    'native-generic-benchmark-cannot-preserve-source-state-failed': (MODEL, '旧实验总状态为 failed，当前通用 Benchmark 的状态推导无法同时保留原总状态和用例结果。'),
    'generic-benchmark-cannot-preserve-failed-experiment-state': (MODEL, '有题库绑定的通用 Benchmark 仍无法原样保留旧实验的 failed 总状态。'),
    'nonterminal-or-partial-experiment': (MODEL, '旧实验尚未结束或为 partial，当前原生历史入口不能保留该状态。'),
    'frozen-evaluation-payload-exceeds-48-KiB': (MODEL, '冻结的单个评估输入超过新版清单的 48 KiB 限制，截断会改变评估内容。'),
    'original-evaluator-count-exceeds-native-limit-of-three': (MODEL, '原实验使用超过三个评估器，新版此类原生实验最多支持三个。'),
    'native-generic-benchmark-comment-unsupported': (MODEL, '旧评论属于通用 Benchmark，新版原生评论入口限于 Harbor。该行仅指评论。'),
    'session-without-account-or-owned-execution': (EVIDENCE, '会话既无可匹配的旧账号，也无同账号、同任务的执行记录。需同时核实归属和执行。'),
    'session-without-owned-execution': (EVIDENCE, '会话账号存在，但找不到同账号、同任务的 Execution，无法挂接原执行。'),
    'attachment-file-not-found': (EVIDENCE, '缺少外部附件正文，SQLite 仅保存引用。需按原大小与 SHA-256 从备份恢复。'),
    'original-execution-dataset-missing': (EVIDENCE, '实验计划引用的源数据集缺失。需找回原数据集及对应版本。'),
    'native-execution-plan-not-reconstructed': (EVIDENCE, '源数据集仍在，但凭现有记录未能还原原生执行计划。需核对执行证据。'),
    'invalid-or-ambiguous-execution-match': (EVIDENCE, '执行匹配未通过校验。需核对原执行、所有者、匹配唯一性与结果格式。'),
    'no-completed-debug-report': (EVIDENCE, '源库缺少已完成且含正文的诊断报告，无法还原成功报告。'),
    'registered-agent-identity-not-mapped': (IDENTITY, '旧代理登记缺少已验证的新版身份映射，需核对原用户、系统代理身份及可见范围。'),
    'device-identity-requires-native-device-binding': (IDENTITY, '旧设备身份尚未绑定到新版设备，静态资料需与旧在线状态分别处理。'),
    'device-configuration-requires-native-device-binding': (IDENTITY, '旧设备配置属于原设备及其修订，恢复实际配置值前需先核对设备绑定。'),
    'outside verified experiment results or earlier retry': (CONVERSION, '当前导入仅确认选中的最终结果。这些旧尝试、评估或附件需验证历史重试关系。'),
    'skill-optimization-history-not-mapped': (CONVERSION, '需实现技能优化会话、计划、条目和修复记录的转换，并校验技能基线与状态。'),
    'historical-trace-attempt-not-mapped': (CONVERSION, '历史 Trace 生成尝试尚未转换，需关联原实验、用例、设备及 Trace。'),
    'debug-skill-analysis-history-not-mapped': (CONVERSION, '技能分析运行历史尚无转换。需核对运行状态，失败或跳过的分析不能计作成功报告。'),
    'skill-quality-evaluation-not-mapped': (CONVERSION, '技能质量评估、快照与问题明细需关联原技能版本，并验证维度及评分。'),
    'native-skill-workbench-history-not-mapped': (CONVERSION, '工作台原生实验缺少已验证的历史转换，需保留原会话、技能版本和评分结果。'),
    'published-asset-version-not-mapped': (CONVERSION, '资产头与发布版本尚未转换，需匹配目标修订、来源和可见范围。'),
    'skill-workbench-session-not-mapped': (CONVERSION, '工作台会话尚未转换，需恢复原文件及生成、优化会话之间的关联。'),
    'skill-workbench-task-history-not-mapped': (CONVERSION, '工作台任务历史需关联原会话和结果，并保留任务状态。'),
    'generator-message-history-not-mapped': (CONVERSION, '生成器消息尚未转换，需校验原会话、消息角色、内容与顺序。'),
    'generator-session-history-not-mapped': (CONVERSION, '生成器会话尚未转换，需校验原用户的工作区文件和聊天记录。'),
    'versioned-evaluator-catalogue-not-mapped': (CONVERSION, '自定义评估器目录需逐项验证版本、模型配置与依赖。'),
    'diagnosis-conversation-not-mapped': (CONVERSION, '诊断对话与消息尚未转换，需校验执行归属、消息角色和顺序。'),
    'grayscale-task-plan-and-results-not-mapped': (CONVERSION, '灰度任务需恢复 A/B 技能版本、输入、评估器与用例结果。'),
    'versioned-skill-flow-not-mapped': (CONVERSION, '旧技能解析图需核对技能版本与新版图格式。'),
    'versioned-skill-files-not-mapped': (CONVERSION, '完整技能版本需核对原发布文件及其内容，当前工具没有对应转换。'),
    'framework-thread-identity-not-mapped': (CONVERSION, '框架线程标识与元数据尚未映射到原账号下的目标执行。'),
    'private-settings-and-secret-references-not-mapped': (CONVERSION, '私有设置需要分别映射普通配置与凭据引用，并保留账号作用域。'),
    'source-experiment-comment-not-mapped': (CONVERSION, '旧评论尚无已验证的原生挂接方式，需确认所属实验和评论可见范围。'),
    'DATASET_FAULT_MODE_UNKNOWN': (MODEL, '数据集引用新版目录中未登记的故障模式，需支持等价模式后再迁。'),
    'missing-or-conflicting-owner': (EVIDENCE, '源账号缺失或与目标身份冲突，需核实所有者后再迁。'),
    'invalid-or-conflicting-legacy-username': (EVIDENCE, '旧账号名未通过校验或与保留账号冲突，需核对原始身份。'),
    'account-ownership-conflict': (EVIDENCE, '目标账号的登录名与身份标识未能唯一匹配；请核对写入回执及目标账号记录。'),
    'missing-owned-collaboration': (EVIDENCE, '找不到同一所有者的父协作记录，无法挂接此事件或绑定。'),
    'no-indexed-execution-for-owner': (EVIDENCE, '未找到原账号已建立索引的执行，诊断或分析无法关联。'),
    'incomplete-case-retry-chain': (EVIDENCE, '源用例的重试链缺少环节，无法确定最终尝试。'),
    'ambiguous-case-retry-chain': (EVIDENCE, '同一用例有多个可能的最终尝试，需核实重试顺序。'),
    'attachment-checksum-mismatch': (EVIDENCE, '附件的 SHA-256 与旧库引用不一致，需找回相符的原件。'),
    'attachment-size-mismatch': (EVIDENCE, '附件大小与旧库引用不一致，需找回完整原件。'),
    'skill-version-source-files-required': (EVIDENCE, '技能版本的外部文件缺失、路径不符或不属于原文件目录。请核对旧版本清单并恢复原件。'),
    'skill-version-main-content-mismatch': (EVIDENCE, '原 SKILL.md 与数据库版本正文不一致，需核对原始版本。'),
    'unsupported-skill-catalog-history': (MODEL, '当前转换仅支持有完整版本记录的私有技能。'),
    'unsupported-skill-verification': (MODEL, '旧版本带有尚未适配的外部验证记录或企业技能关联。'),
    'workspace-skill-version-not-identified': (EVIDENCE, '同账号下未能唯一确定原私有技能及其基线版本。'),
    'workspace-session-link-unverified': (EVIDENCE, '关联会话不存在或不属于源账号，无法恢复原会话关联。'),
    'workspace-target-dependency-not-verified': (EVIDENCE, '依赖的技能版本或关联会话尚未在同一账号下成功回读。请先核对依赖记录。'),
    'workbench-stage-not-representable': (MODEL, '工作台阶段、视图或来源缺少原生对应项。旧 preparing 会话无法保持原阶段。'),
    'optimization-plan-item-not-representable': (MODEL, '优化计划条目的路由、状态或排序无法原样表示，计划及所属条目一起保留于原库。'),
    'optimization-repair-history-not-mapped': (CONVERSION, '旧技能优化修复记录需要关联修复来源、技能版本与修复结果，当前未实现该转换。'),
    'optimization-plan-status-not-representable': (MODEL, '当前仅适配可核实的 applied 优化计划。原 confirmed 等状态和所属条目未写入。'),
    'multiple-optimization-plans': (MODEL, '旧会话关联多份计划，新版会话仅持有一份当前计划，无法无歧义还原。'),
    'invalid-workspace-history': (EVIDENCE, '旧工作区字段、日期、文件路径、大小或消息格式未通过原生导入校验。'),
    'no native row mapping': (CONVERSION, '本次脚本没有为该源表定义原生转换，是否可迁仍需核对业务字段。'),
    'outside supported projection': (REVIEW, '该源行未匹配到已支持的迁移回执，需结合表名、rowid 和写入回执核对。'),
}


def explain_skips(summary, coverage_path):
    by_reason = defaultdict(Counter)
    by_table = Counter()
    with coverage_path.open(encoding='utf-8') as stream:
        header = json.loads(next(stream))
        if header['source_sha256'] != summary['source_sha256']:
            raise ValueError('逐行报告与汇总报告的源库摘要不一致')
        for line in stream:
            row = json.loads(line)
            if row['state'] == 'skipped':
                by_reason[row['reason']][row['table']] += 1
                by_table[row['table']] += 1
    totals = {reason: sum(tables.values()) for reason, tables in by_reason.items()}
    expected_tables = {t: v['skipped'] for t, v in summary['by_table'].items() if v['skipped']}
    if (totals != summary['skipped_by_reason'] or dict(by_table) != expected_tables
            or sum(totals.values()) != summary['counts']['skipped']):
        raise ValueError('逐行报告的跳过原因、源表或行数与汇总报告不一致')
    grouped = defaultdict(list)
    for code in sorted(totals, key=lambda c: (-totals[c], c)):
        category, text = REASONS.get(code, (REVIEW, '请按下列原始原因码和源表核对关联记录，再判断可迁性。'))
        grouped[category].append(dict(code=code, description=text, rows=totals[code],
                                      tables=dict(sorted(by_reason[code].items()))))
    return [dict(category=category, rows=sum(item['rows'] for item in items), reasons=items)
            for category, items in grouped.items()]


def format_skips(summary, groups):
    lines = [f"跳过原因明细（共 {summary['counts']['skipped']:,} 行旧库记录）"]
    for group in sorted(groups, key=lambda g: -g['rows']):
        lines.extend(['', f"{group['category']}（{group['rows']:,} 行）"])
        for item in group['reasons']:
            tables = '、'.join(f'{table} {count}' for table, count in item['tables'].items())
            lines.append(f"  {item['rows']:,} 行　{item['description']} [{item['code']}]")
            lines.append(f"    {tables}")
    for part in summary.get('partial_projections', []):
        detail = part.get('workspaceDetails')
        if detail:
            lines.append(f"\n{part['table']} {part['id']}（{part['state']}）")
            if 'versions' in detail:
                lines.append('  技能版本对应：' + '、'.join(f"v{v['source']} → v{v['target']}" for v in detail['versions']))
            if 'skillOriginFromUploadFlag' in detail:
                lines.append('  新版来源标签依据旧 isUploaded 标志映射为 ' + detail['skillOriginFromUploadFlag'] + '，旧库未单独记录创建来源。')
            if detail.get('unmappedSkillFields'):
                lines.append('  未适配的技能字段：' + '、'.join(detail['unmappedSkillFields']))
            if 'unmappedSessionFields' in detail:
                lines.append('  未适配的会话字段：' + '、'.join(detail['unmappedSessionFields']))
            if 'unmappedMessageFields' in detail:
                lines.append('  消息按原顺序保留正文，未适配字段：' + '、'.join(detail['unmappedMessageFields']))
            for msg in detail.get('unmappedMessageBlocks', []):
                lines.append(f"  消息 {msg['messageId']} 含 {msg['count']} 个未适配的结构化内容块。")
            if 'unmappedOptimizationScratchFiles' in detail:
                lines.append(f"  旧优化草稿目录有 {detail['unmappedOptimizationScratchFiles']} 个文件，未写入新版迭代。")
            for plan in detail.get('unmappedPlans', []):
                lines.append(f"  未迁入计划 {plan['id']}，原状态 {plan['status']}。")
            if 'planProjection' in detail:
                lines.append('  已适配的计划条目字段：' + detail['planProjection'] + '。其余计划元数据仅保留于原库。')
        if not part.get('skippedCases'):
            continue
        lines.append(f"\n数据集 {part['id']}，原有 {part['sourceCases']} 个用例，已回读 {part['verifiedCases']} 个。")
        for case in part['skippedCases']:
            lines.append(f"  第 {case['ordinal']} 个用例 {case['caseId']}，故障模式 {case['faultMode']} 未登记。")
    if any(part.get('skippedCases') for part in summary.get('partial_projections', [])):
        lines.append('以上内嵌用例单独计数。每份数据集在旧库行数中只计一行。')
    return '\n'.join(lines) + '\n'


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('summary', type=Path, help='summary.json 或复核时生成的 *-summary.json')
    args = parser.parse_args()
    if not args.summary.name.endswith('summary.json'):
        parser.error('请提供本次汇总报告的路径')
    coverage = args.summary.with_name(args.summary.name[:-len('summary.json')] + 'coverage.jsonl')
    try:
        snapshot = json.loads(args.summary.read_text(encoding='utf-8'))
        print(format_skips(snapshot, explain_skips(snapshot, coverage)), end='')
    except (OSError, KeyError, ValueError, StopIteration) as exc:
        parser.exit(1, f'无法生成跳过原因明细：{exc}\n')
