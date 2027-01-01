"""C 轮开放压力测试，仅扩展开发分区已有的未见语种，不训练模型。"""
import json

import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.parquet as pq

from training import HERE, ROOT, V2, digest, key, materialize
from locale_data import exclude
from calibration import PREVIOUS
from corpus import unique

USED = {**PREVIOUS, 'calibration.jsonl': '18fe8bf3413c7d84248fac17d3c655364a23fba0f9d5c7f08bce923e8f97c495'}


def candidates():
    folder = HERE.parent / 'language/v2'
    path = V2 / 'raw/wiki-train.parquet'
    if digest(path.read_bytes()) != json.loads((folder / 'sources.json').read_bytes())[path.name]['sha256']:
        raise ValueError('WiLI 开放原件变化')
    initial = (V2 / 'open/unknown.jsonl').read_bytes()
    if digest(initial) != json.loads((folder / 'splits.json').read_bytes())['open']['unknown']['sha256']:
        raise ValueError('开放分区变化')
    languages = {json.loads(line)['lang'] for line in initial.splitlines()}
    table = pq.ParquetFile(path)
    names = json.loads(table.schema_arrow.metadata[b'huggingface'])['info']['features']['label']['names']
    ids = pa.array(sorted(names.index(lang) for lang in languages), type=table.schema_arrow.field('label').type)
    for batch in table.iter_batches(batch_size=4096):
        for row in batch.filter(pc.is_in(batch.column('label'), ids)).to_pylist():
            text = row['sentence'].strip()
            group = 'wiki/' + digest(key(text).encode())[:32]
            yield 'open', 'unknown', group, names[row['label']], text


if __name__ == '__main__':
    texts, groups = exclude(USED)
    rows = (row for _, _, row in unique(candidates(), texts) if row['group'] not in groups)
    result = materialize(rows, ROOT / 'open/extended.jsonl')
    print(result['size'], result['groups'], len(result['languages']), result['sha256'])
