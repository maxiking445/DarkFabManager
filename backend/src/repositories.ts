import { existsSync, mkdirSync, renameSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { command } from './process.ts';

export function managedRepoPath(repo:string) {
  if(!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)||repo.split('/').some(part=>part==='.'||part==='..'))throw Error('A GitHub repository in owner/name format is required');
  return resolve(process.env.DATA_DIR||'./data','repos',...repo.split('/'));
}

export async function ensureManagedClone(repo:string) {
  const path=managedRepoPath(repo);
  if(existsSync(join(path,'.git')))return path;
  if(existsSync(path))throw Error(`Clone destination exists but is not a Git repository: ${path}`);
  mkdirSync(join(path,'..'),{recursive:true});
  const result=await command('gh',['repo','clone',repo,path],process.cwd(),120000);
  if(result.code!==0)throw Error(result.stderr||result.stdout||`Could not clone ${repo}`);
  return path;
}

export async function refreshManagedBase(repo:string,branch:string,path:string) {
  if(resolve(path)!==managedRepoPath(repo))return;
  const previous=refreshes.get(path)||Promise.resolve();
  const current=previous.catch(()=>{}).then(async()=>{
    const fetch=await command('git',['fetch','origin',branch],path,120000);
    if(fetch.code!==0)throw Error(`git fetch: ${fetch.stderr||fetch.stdout}`);
    const projectFile=join(path,'.darkfab','project.json');
    if(existsSync(projectFile)) {
      const tracked=await command('git',['ls-files','--error-unmatch','--','.darkfab/project.json'],path);
      const incoming=await command('git',['cat-file','-e','FETCH_HEAD:.darkfab/project.json'],path);
      if(tracked.code!==0&&incoming.code===0) {
        const backupDir=join(process.env.DATA_DIR||'./data','project-backups',...repo.split('/'));
        mkdirSync(backupDir,{recursive:true});
        renameSync(projectFile,join(backupDir,`project-${randomUUID()}.json`));
      }
    }
    for(const args of [['checkout',branch],['merge','--ff-only','FETCH_HEAD']]) {
      const result=await command('git',args,path,120000);
      if(result.code!==0)throw Error(`git ${args[0]}: ${result.stderr||result.stdout}`);
    }
  });
  refreshes.set(path,current);
  try { await current; } finally { if(refreshes.get(path)===current)refreshes.delete(path); }
}

const refreshes=new Map<string,Promise<void>>();
