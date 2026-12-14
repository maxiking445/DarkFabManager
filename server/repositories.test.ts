import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { managedRepoPath, refreshManagedBase } from './repositories.ts';

test('managed clone preserves a local project file when the remote starts tracking it',async()=>{
  const root=mkdtempSync(join(tmpdir(),'darkfab-refresh-'));
  const previousDataDir=process.env.DATA_DIR;
  process.env.DATA_DIR=join(root,'data');
  const seed=join(root,'seed'),remote=join(root,'remote.git');
  const git=(args:string[],cwd=root)=>execFileSync('git',args,{cwd,stdio:'pipe'}).toString().trim();
  try {
    mkdirSync(seed);
    git(['init','-b','main'],seed);
    git(['config','user.name','Test'],seed);
    git(['config','user.email','test@example.invalid'],seed);
    writeFileSync(join(seed,'README.md'),'Test\n');
    git(['add','.'],seed);
    git(['commit','-m','Initial'],seed);
    git(['init','--bare',remote]);
    git(['remote','add','origin',remote],seed);
    git(['push','-u','origin','main'],seed);
    git(['symbolic-ref','HEAD','refs/heads/main'],remote);

    const managed=managedRepoPath('owner/demo');
    mkdirSync(join(managed,'..'),{recursive:true});
    git(['clone',remote,managed]);
    mkdirSync(join(managed,'.darkfab'));
    writeFileSync(join(managed,'.darkfab','project.json'),'local settings\n');

    mkdirSync(join(seed,'.darkfab'));
    writeFileSync(join(seed,'.darkfab','project.json'),'tracked settings\n');
    git(['add','.darkfab/project.json'],seed);
    git(['commit','-m','Track project settings'],seed);
    git(['push','origin','main'],seed);

    await refreshManagedBase('owner/demo','main',managed);
    assert.equal(readFileSync(join(managed,'.darkfab','project.json'),'utf8'),'tracked settings\n');
    const backups=readdirSync(join(root,'data','project-backups','owner','demo'));
    assert.equal(backups.length,1);
    assert.equal(readFileSync(join(root,'data','project-backups','owner','demo',backups[0]),'utf8'),'local settings\n');
    assert.equal(git(['status','--porcelain'],managed),'');
  } finally {
    if(previousDataDir===undefined)delete process.env.DATA_DIR; else process.env.DATA_DIR=previousDataDir;
    rmSync(root,{recursive:true,force:true});
  }
});
