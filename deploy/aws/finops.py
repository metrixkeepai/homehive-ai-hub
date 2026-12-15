"""Build the additive RDS migration from the staged source without external dispatch."""
from pathlib import Path
import re
def build(folder):
    def sql(name):
        return (Path(folder)/('finops'+('-'+name if name else '')+'.sql')).read_text()
    # Preserve the view and both financial functions. Discard only the legacy tick producer.
    monitor=sql('monitor')
    parity=sql('parity')
    view=monitor[monitor.index('create or replace view public.finops_catalogue'):]
    rollout=parity[:parity.index('CREATE OR REPLACE FUNCTION public.finops_dispatch()')]
    posting=parity[parity.index('CREATE OR REPLACE FUNCTION public.finops_post('):]
    focus=sql('focus').strip()
    if not focus.startswith('begin;') or not focus.endswith('commit;'):raise ValueError('focus drift')
    data='\n'.join([sql(''),sql('consent'),sql('export'),sql('identity'),view,sql('entries'),
       sql('state'),sql('links'),rollout,posting,focus[6:-7],Path(__file__).with_name('dispatch.sql').read_text()])
    if re.search(r'run\.app|supabase\.co|net\.http|cron\.schedule|finops_qa_|https?://|disable row level security',data,re.I):
        raise ValueError('external or unsafe SQL in AWS migration')
    return data
if __name__=='__main__':print(build(Path(__file__).resolve().parents[1]))
