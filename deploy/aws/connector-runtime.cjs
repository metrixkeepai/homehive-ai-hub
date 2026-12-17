// Only copy locked external dependencies reachable from the compiled worker.
const fs = require('node:fs'), path = require('node:path'), {isBuiltin}=require('node:module');
const seen = new Set();
function copy(name, cwd, optional=false) {
  if (!/^(@[\w.-]+\/)?[\w.-]+$/.test(name) || name.includes('..')) throw Error('Unexpected dependency');
  for (let here=cwd; here.startsWith('/app'); here=path.dirname(here)) {
    const dir=path.join(here,'node_modules',name);
    if(!fs.existsSync(path.join(dir,'package.json'))) continue;
    if (seen.has(dir)) return;
    if(fs.realpathSync(dir)!==dir) throw Error('Unexpected symlink '+name);
    seen.add(dir);
    const pkg=JSON.parse(fs.readFileSync(path.join(dir,'package.json')));
    fs.cpSync(dir,'/production'+dir.slice(4),{recursive:true,filter:p=>path.basename(p)!=='node_modules'});
    const opt=pkg.optionalDependencies||{};
    for(const d of Object.keys({...pkg.dependencies,...opt,...pkg.peerDependencies}))
      copy(d,dir,d in opt || pkg.peerDependenciesMeta?.[d]?.optional===true);
    return;
  }
  if(!optional)throw Error('Missing locked dependency '+name);
}
fs.mkdirSync('/production/node_modules',{recursive:true});
const meta=JSON.parse(fs.readFileSync('/app/connector.json'));
for(const out of Object.values(meta.outputs)) for(const {external,path:p} of out.imports) {
  if (!external || isBuiltin(p))continue;
  copy(p.split('/').slice(0,p.startsWith('@')?2:1).join('/'),'/app');
}
console.log('Connector external packages',seen.size);
