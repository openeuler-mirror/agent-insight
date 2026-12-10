"""Optional Agent Insight adapter. Run in the diagnosis run directory."""
import argparse
import io
import json
import os
import subprocess
import sys
import tempfile
from collections import Counter
from contextlib import redirect_stdout
from pathlib import Path

import fault_mode_registry
from trajectory import build_view, render
from trace_bundle_to_trajectory import convert
from verify_output import EARLY_EXCLUSION, check_candidates, early_exclusion_error

SCRIPTS = Path(__file__).resolve().parent


def read(name):
    path = Path(name)
    if path.is_symlink() or not path.is_file():
        raise ValueError(f"缺少有效的 {name}")
    return json.loads(path.read_text(encoding="utf-8"))


def publish(name, value):
    data = json.dumps(value, ensure_ascii=False).encode()
    with tempfile.NamedTemporaryFile(dir=".", delete=False) as tmp:
        tmp.write(data)
    try:
        try:
            os.link(tmp.name, name)
        except FileExistsError:
            if read(name) != value:
                raise ValueError(f"{name} 与已发布快照冲突")
    finally:
        os.unlink(tmp.name)


def script(name, *args):
    result = subprocess.run([sys.executable, str(SCRIPTS / name), *args],
                            capture_output=True, text=True)
    if result.returncode:
        raise ValueError((result.stderr or result.stdout)[-2400:])
    return result.stdout


def complete_empty_scan(initial):
    publish('candidates.json', initial)
    publish('output.json', [])
    publish('review.json', initial)


def submit(stage, require_disposition=False, prepare_views=False):
    if stage == 'prepare':
        trajectory = convert(read('bundle.json'))
        if not trajectory['events']:
            raise ValueError("轨迹没有可诊断的采集事件")
        publish('trajectory.json', trajectory)
        return

    trajectory = read('trajectory.json')
    events = trajectory['events']
    if stage == 'profile':
        if prepare_views:
            l1 = build_view(trajectory, level=1)
            l2 = build_view(trajectory, level=2)
            publish('nodes_L1.json', l1)
            publish('nodes_L2.json', l2)
            index = io.StringIO()
            with redirect_stdout(index):
                if goal := trajectory.get('goal'):
                    print('采集的任务原文：')
                    print(goal)
                    print()
                render(l2)
            Path('scan-index.txt').write_text(index.getvalue(), encoding='utf-8')
        view = read('nodes_L1.json')
        if not isinstance(view.get('steps'), list):
            raise ValueError("节点视图缺少 steps")
        publish('profile.json', {
            'eventCount': len(events), 'l1Count': len(view['steps']),
            'agents': dict(Counter(e['agent_name'] for e in events)),
            'tools': dict(Counter(e['meta']['tool'] for e in events if e['meta'].get('tool'))),
        })
        return

    read('profile.json')
    initial = read('scan.json') if stage != 'scan' else None
    if stage == 'verify' and all(c.get('level') == EARLY_EXCLUSION for c in initial):
        complete_empty_scan(initial)
    candidates = read('candidates.json')
    if not isinstance(candidates, list):
        raise ValueError("candidates.json 必须为数组")
    keys = set()
    events_by_id = {str(event['event_id']): event for event in events}
    for c in candidates:
        if not isinstance(c, dict) or not isinstance(c.get('fm_id'), str) or not isinstance(c.get('note'), str):
            raise ValueError("候选缺少模式或说明")
        key = (c['step_index'], c['fm_id'])
        identity = key if stage == 'scan' or not require_disposition else c.get('candidate_id')
        if (type(key[0]) is not int or not 0 <= key[0] < len(events) or not key[1]
                or (require_disposition and not isinstance(c.get('candidate_id'), str))
                or identity in keys):
            raise ValueError(f"候选定位重复或无效 {key}")
        keys.add(identity)
        if problem := early_exclusion_error(c, events_by_id):
            raise ValueError(f"{key}: {problem}")
    if stage == 'scan':
        if require_disposition and any(
            c.get('candidate_id') != f"{c['step_index']}:{c['fm_id']}" for c in candidates
        ):
            raise ValueError("初筛候选 ID 必须为 step_index:fm_id")
        publish('scan.json', candidates)
        return
    early = {c.get('candidate_id') or (c['step_index'], c['fm_id']): c
             for c in initial if c.get('level') == EARLY_EXCLUSION}
    reviewed_early = {c.get('candidate_id') or (c['step_index'], c['fm_id']): c
                      for c in candidates if c.get('level') == EARLY_EXCLUSION}
    if early != reviewed_early:
        raise ValueError("已发布的初筛排除项须原样保留，不得重新核查")
    if require_disposition or any('candidate_id' in c for c in initial):
        initial_ids = {c['candidate_id']: c['step_index'] for c in initial}
        reviewed_ids = {c['candidate_id']: c['step_index'] for c in candidates}
        if len(initial_ids) != len(initial) or len(reviewed_ids) != len(candidates) or initial_ids != reviewed_ids:
            raise ValueError("核查须保留所有初筛候选的 ID 和显现步骤")
    elif Counter(c['step_index'] for c in initial) != Counter(c['step_index'] for c in candidates):
        raise ValueError("核查列表与初筛候选的显现节点不一致")
    for c in candidates:
        if type(c.get('confirmed')) is not bool or (not c['confirmed'] and not c.get('reason')):
            raise ValueError("候选缺少核查结论或理由")
    if stage == 'review':
        if require_disposition:
            output = read('output.json')
            if not isinstance(output, list):
                raise ValueError("最终清单草稿须为数组")
            valid, message = check_candidates('candidates.json', output, strict=True, events=events_by_id)
            if not valid:
                raise ValueError(message)
        publish('review.json', candidates)
        return

    if read('review.json') != candidates:
        raise ValueError("核查快照与最终候选不一致")
    trajectory = read('trajectory.json')
    if convert(read('bundle.json')) != trajectory:
        raise ValueError("归一化轨迹与输入不一致")
    script('trajectory.py', 'trajectory.json', 'nodes', '--level', '2', '--out', 'verify-nodes.json')
    confirmed = {(c['step_index'], c['fm_id']) for c in candidates if c['confirmed']}
    output = read('output.json')
    for group in output:
        for finding in group['fm_list']:
            if (group['step_index'], finding['fm_type']) not in confirmed:
                raise ValueError("显现点与已确认候选不一致")
    log = script('verify_output.py', '--trajectory', 'trajectory.json', '--output', 'output.json',
                 '--nodes', 'verify-nodes.json', '--candidates', 'candidates.json',
                 *(['--require-disposition'] if require_disposition else []))
    validation = {'passed': True, 'checks': log.splitlines()}
    mode_ids = {finding['fm_type'] for group in output for finding in group['fm_list']}
    if mode_ids:
        patterns = fault_mode_registry.load_patterns()
        validation['developmentNodes'] = {
            mode: {key: {'category': node['category'], 'label': node.get('label', node['category'])}
                   for key, node in fault_mode_registry.timeline_nodes(patterns.get(mode, {})).items()}
            for mode in sorted(mode_ids)
        }
    publish('validation.json', validation)
    print("诊断产物校验通过。")


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('stage', choices=['prepare', 'profile', 'scan', 'review', 'verify'])
    parser.add_argument('--require-disposition', action='store_true')
    parser.add_argument('--prepare-views', action='store_true')
    args = parser.parse_args()
    try:
        submit(args.stage, args.require_disposition, args.prepare_views)
    except (ValueError, OSError, KeyError, TypeError) as exc:
        sys.exit(str(exc))
