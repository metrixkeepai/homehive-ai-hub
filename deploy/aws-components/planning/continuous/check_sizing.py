"""Cross-check isolated planning inputs and calculate 31-day size sensitivity."""
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from continuous_cost import AI, CAP, CPU, D, GB, LOADS, estimate


def expected():
    sizes = {}
    for name, web, memory, storage in [('original', 1024, 2048, 1024),
                                       ('half_cpu', 512, 2048, 1024),
                                       ('half_both', 512, 1024, 1024),
                                       ('floor', 256, 512, 512)]:
        sizes[name] = dict(web_cpu=web, web_mib=memory, storage_cpu=256, storage_mib=storage)
    workloads = {}
    for load in LOADS:
        row = estimate(load)
        # Keep precision from the component-level breakdown, rounding only in output.
        total = sum(map(D, row['awsBreakdown'].values())) + AI
        if format(total, '.2f') != row['combined']:
            raise ValueError('Review component rounding before repricing')
        workloads[load] = str(total)
    return dict(sizes=sizes, hours=744, cpu_rate=str(CPU), gib_rate=str(GB), workloads=workloads)


def verify():
    data = json.loads((HERE / 'rates.json').read_text())
    if data != expected():
        raise ValueError('Review stale pricing inputs against continuous_cost.py')
    for name, size in data['sizes'].items():
        cpu = D(size['web_cpu'] + size['storage_cpu']) / 1024
        memory = D(size['web_mib'] + size['storage_mib']) / 1024
        savings = (CPU * (D('1.25') - cpu) + GB * (3 - memory)) * data['hours']
        amounts = {k: D(v) - savings for k, v in data['workloads'].items()}
        if min(amounts.values()) <= CAP or savings < 0:
            raise ValueError('Review assumptions and the unchanged expenditure limit')
        print(name, 'savings', format(savings, '.2f'),
              {k: format(v, '.2f') for k, v in amounts.items()})


if __name__ == '__main__':
    verify()
