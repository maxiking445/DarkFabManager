import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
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

/**
 * Brings the managed clone up to date. Local changes must never block this: files that the update would overwrite are
 * set aside and afterwards restored (when `keepLocal` says the local copy still counts) or saved under project-backups.
 */
export async function refreshManagedBase(repo:string,branch:string,path:string,keepLocal:(file:string)=>boolean=file=>file.startsWith('.darkfab/'),published=false) {
  if(!published&&resolve(path)!==managedRepoPath(repo))return;
  const previous=refreshes.get(path)||Promise.resolve();
  const current=previous.catch(()=>{}).then(()=>update(repo,branch,path,keepLocal));
  refreshes.set(path,current);
  try { await current; } finally { if(refreshes.get(path)===current)refreshes.delete(path); }
}

async function update(repo:string,branch:string,path:string,keepLocal:(file:string)=>boolean) {
  const git=(...args:string[])=>command('git',args,path,120000);
  const must=async(...args:string[])=>{const result=await git(...args);if(result.code!==0)throw Error(`git ${args[0]}: ${result.stderr||result.stdout}`);return result.stdout;};
  const identity=['-c','user.name=DarkFab Agent','-c','user.email=agent@darkfab.local'];
  await must('fetch','origin',branch);
  if((await git('rev-parse','-q','--verify','MERGE_HEAD')).code===0)await must('merge','--abort');
  if((await git('checkout',branch)).code!==0) {
    await must(...identity,'stash','push','-u','-m','darkfab: set aside to update the managed clone');
    await must('checkout',branch);
  }
  const saved:{file:string;content:Buffer|null;tracked:boolean}[]=[];
  try {
    for(const file of (await must('diff','--name-only','--no-renames','HEAD','FETCH_HEAD')).split('\n').filter(Boolean)) {
      const full=join(path,file);
      // "Tracked" means committed: a file can also be staged without being part of HEAD.
      const tracked=(await git('cat-file','-e',`HEAD:${file}`)).code===0;
      const staged=!tracked&&(await git('ls-files','--error-unmatch','--',file)).code===0;
      if(tracked?(await git('diff','--quiet','HEAD','--',file)).code===0:!staged&&!existsSync(full))continue;
      saved.push({file,content:existsSync(full)?readFileSync(full):null,tracked});
      if(tracked)await must('checkout','HEAD','--',file);
      else {
        if(staged)await must('rm','--cached','--force','--quiet','--',file);
        rmSync(full,{force:true});
      }
    }
    if((await git('merge','--ff-only','FETCH_HEAD')).code!==0) {
      // Local commits that the remote does not have: keep them on a backup branch and follow the remote.
      if((await git('merge-base','--is-ancestor','HEAD','FETCH_HEAD')).code!==0) {
        await must('branch',`darkfab/backup-${randomUUID()}`);
        await must(...identity,'stash','push','-u','-m','darkfab: set aside before resetting the managed clone');
        await must('reset','--hard','FETCH_HEAD');
      } else await must('merge','--ff-only','FETCH_HEAD');
    }
  } finally {
    for(const {file,content,tracked} of saved) {
      // An untracked project file that the remote now tracks gives way to the remote version.
      if(keepLocal(file)&&(tracked||file!=='.darkfab/project.json')) {
        if(content===null)rmSync(join(path,file),{force:true});
        else { mkdirSync(dirname(join(path,file)),{recursive:true}); writeFileSync(join(path,file),content); }
      } else if(content!==null) {
        const backupDir=join(process.env.DATA_DIR||'./data','project-backups',...repo.split('/'));
        mkdirSync(backupDir,{recursive:true});
        writeFileSync(join(backupDir,`${basename(file,extname(file))}-${randomUUID()}${extname(file)}`),content);
      }
    }
  }
}

const refreshes=new Map<string,Promise<void>>();
