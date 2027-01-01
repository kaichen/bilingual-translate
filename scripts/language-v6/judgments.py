"""独立合并两个盲读顺序。保留原始分组、原文和编号，不读取预测。"""
from collections import Counter
import json

from passages import CODES, HERE, ROOT, digest, masked, ordered, path_for, record, save

KNOWN = set(CODES.values())
LABELS = KNOWN | {'other', 'unclear', 'mixed'}


def resolve(project, a, b):
    if a not in LABELS or b not in LABELS:
        raise ValueError('无效的段落判读')
    if a != b:
        return project, 'disagree'
    if a in ('mixed', 'unclear'):
        return project, a
    if a == 'other':
        return ('und' if project in KNOWN else project), 'other'
    return a, 'known'


def match(rows, side, data):
    labels = data.split()
    if len(rows) != len(labels) or not set(labels) <= LABELS:
        raise ValueError('判读数量或标签不符 ' + side)
    pairs = {row['id']: lang for row, lang in zip(ordered(rows, side), labels, strict=True)}
    if len(pairs) != len(rows):
        raise ValueError('段落标识重复')
    return pairs


def prepare():
    spec = json.loads((HERE / 'articles.json').read_bytes())
    banks = {}
    for name, info in spec.items():
        if name.startswith('masked-'):
            continue
        data = path_for(name).read_bytes()
        if digest(data) != info['sha256']:
            raise ValueError('原始段落变化 ' + name)
        banks[name] = list(map(json.loads, data.splitlines()))
    rows = [row for batch in banks.values() for row in batch]
    votes, result = {}, {}
    for side in 'ab':
        if digest(masked(rows, side)) != spec['masked-' + side]['sha256']:
            raise ValueError('匿名输入变化 ' + side)
        path = HERE / ('labels-' + side + '.txt')
        data = path.read_bytes()
        votes[side] = match(rows, side, data.decode('utf-8'))
        result[side] = dict(size=len(rows), sha256=digest(data))
    for name, batch in banks.items():
        revised, categories, changed = [], Counter(), 0
        for row in batch:
            a, b = [votes[s][row['id']] for s in 'ab']
            label, decision = resolve(row['lang'], a, b)
            categories[decision] += 1
            changed += label != row['lang']
            revised.append(dict(row, lang=label))
        result[name] = dict(record('passages/' + name, revised), categories=categories, changed=changed)
    save(HERE / 'judgments.json', (json.dumps(result, indent=2) + '\n').encode())


if __name__ == '__main__':
    prepare()
