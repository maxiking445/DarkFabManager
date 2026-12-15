import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faPlay } from '@fortawesome/free-solid-svg-icons';
import { parseRoute, routeHash, sameDestination, type View } from './navigation';
import { RunList, mergeEvents, type Run, type RunEvent } from './RunList';
import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { RoleSelector, roleNames } from './RoleSelector';
import { TicketBoard } from './TicketBoard';
import './style.css';
import './settings.css';

type Project={id:number;name:string;repo_path:string;github_repo:string;target_branch:string;definition:any};
type Ticket={id:number;project_id:number;title:string;description:string;acceptance:string;instructions:string;test_instructions:string;ticket_type:'story'|'bugfix'|'feature';desired_behavior:string;unacceptable_behavior:string;agent_assignments:Record<string,number>;review_agents?:number[];required_capabilities:Record<string,string[]>;priority:number;status:string;flag:string;wait_reason:string;role_models:any;check_config?:any;revision:number;pr_url:string;repair_count:number};
type State={projects:Project[];tickets:Ticket[];roles:any[];roleCatalog?:any[];agents:any[];jobs:any[];runs:any[];settings:any};
const roles=['clarify','implement','test','review','ux'];
async function api(path:string,method='GET',data?:any){const options:RequestInit={method};if(data!==undefined){options.headers={'content-type':'application/json'};options.body=JSON.stringify(data)}const r=await fetch('/api'+path,options);const result=await r.json();if(!r.ok)throw Error(result.error||`HTTP ${r.status}`);return result;}
function emptyProject():Project{return{id:0,name:'',repo_path:'',github_repo:'',target_branch:'main',definition:{purpose:'',audience:'',behavior:'',scope:'',boundaries:'',languages:'',frameworks:'',runtime:'',packageManager:'',database:'',architecture:'',conventions:'',installCommand:'',startCommand:'',buildCommand:'',testCommand:'',testEnvironment:'',qualityRules:'',requiredChecks:[],workerLimit:2,mergeMethod:'squash',codeReview:false,notes:''}};}
function emptyTicket(projectId:number):Ticket{return{id:0,project_id:projectId,title:'',description:'',acceptance:'',instructions:'',test_instructions:'',ticket_type:'feature',desired_behavior:'',unacceptable_behavior:'',agent_assignments:{},review_agents:[],required_capabilities:{},priority:2,status:'draft',flag:'',wait_reason:'',role_models:{},check_config:{},revision:1,pr_url:'',repair_count:0};}
function readLocation() {
  const hash = location.hash;
  // A ticket link stays shareable while its history entry records the workspace beneath it.
  const origin: unknown = history.state?.ticketOrigin;
  return { hash, origin: typeof origin === 'string' ? origin : null };
}

function isPlainClick(event: React.MouseEvent<HTMLAnchorElement>) {
  return event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey;
}

function App(){
  const [state,setState]=useState<State>({projects:[],tickets:[],roles:[],agents:[],jobs:[],runs:[],settings:{}});
  const [workspace,setWorkspace]=useState(readLocation);
  const {hash,origin}=workspace;
  const route=parseRoute(hash);
  const {selected}=route;
  const underlying=origin!==null && selected ? parseRoute(origin) : route;
  const {selectedRun,invalid}=underlying;
  const view=underlying.view==='ticket'?'board':underlying.view;
  const requested=underlying.projectId;
  const tab = 'tab' in underlying ? underlying.tab : 'providers';
  const [loaded,setLoaded]=useState(false);
  const ticket=state.tickets.find(t=>t.id===selected);
  const defaultProject=state.projects[0]?.id ?? 0;
  const projectId=(origin===null ? ticket?.project_id : undefined)
    ?? state.projects.find(p=>p.id===requested)?.id ?? defaultProject;
  const ticketProject=ticket?.project_id ?? (route.projectId || projectId);
  const setView=(next:View,id=0,project=projectId)=>{
    location.hash=routeHash(next,project,id);
  };
  const [detail,setDetail]=useState<any>(null),[draft,setDraft]=useState<Ticket|null>(null),[projectDraft,setProjectDraft]=useState<Project|null>(null);
  const [providers,setProviders]=useState<any>({}),[inspection,setInspection]=useState<any>(null),[error,setError]=useState(''),[notice,setNotice]=useState(''),[comment,setComment]=useState(''),[preview,setPreview]=useState<any>(null);
  const [agentDraft,setAgentDraft]=useState<any>(null);
  const [jobDraft,setJobDraft]=useState<any>(null),[login,setLogin]=useState<any>(null),[githubRepos,setGithubRepos]=useState<any[]>([]);
  const loginComplete=login?.status==='complete';
  const [dialogError,setDialogError]=useState('');
  const [dialogNotice,setDialogNotice]=useState('');
  const [saving,setSaving]=useState(false);
  const original=React.useRef<Ticket|null>(null);
  const trigger=React.useRef<HTMLElement|null>(null);
  const ticketSession=React.useRef(0);
  const navigating=React.useRef(false);
  const dirty=!!draft?.id && JSON.stringify(original.current)!==JSON.stringify(draft);
  const hasUnsavedTicket=!!selected && (dirty || !!comment);
  const confirmDiscard=()=>!saving && (!hasUnsavedTicket || window.confirm('Discard unsaved changes and comments?'));

  function resetTicket() {
    ticketSession.current++;
    original.current=null;
    setDraft(null);
    setPreview(null);
    setComment('');
    setDetail(null);
    setDialogError('');
    setDialogNotice('');
  }

  useEffect(()=>{
    const restore=()=>{
      const next=readLocation();
      const same=sameDestination(hash,next.hash,defaultProject);
      if(!same && selected && !navigating.current && !confirmDiscard()){
        history.pushState({ticketOrigin:origin},'',hash || location.pathname+location.search);
        return;
      }
      navigating.current=false;
      setWorkspace(next);
      if(same)return;
      trigger.current=null;
      resetTicket();
      setEvents([]);setPlaceholder('Loading…');setOlderRun(null);setError('');
    };
    window.addEventListener('hashchange',restore);
    return ()=>window.removeEventListener('hashchange',restore);
  },[hash,origin,selected,defaultProject,hasUnsavedTicket,saving]);

  useEffect(()=>{
    if(!hasUnsavedTicket && !(selected && saving))return;
    const warn=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue=true};
    window.addEventListener('beforeunload',warn);
    return ()=>window.removeEventListener('beforeunload',warn);
  },[hasUnsavedTicket,selected,saving]);

  useEffect(()=>{
    if(!loaded || invalid || hash!==location.hash || (selected && !ticket))return;
    if(requested && !selected)return;
    const canonical=selected ? routeHash('ticket',ticketProject,selected)
      : routeHash(view,projectId,view==='settings'?tab:selectedRun);
    if(hash!==canonical){
      history.replaceState(history.state,'',canonical);
      setWorkspace(readLocation());
    }
  },[loaded,invalid,hash,requested,projectId,ticket,ticketProject,view,selected,selectedRun,tab]);
  const request=React.useRef(0);
  const refresh=async()=>{
    const version=++request.current;
    try{
      const data=await api('/state');
      if(version===request.current){setState(data);setLoaded(true)}
    }catch(e){if(version===request.current)setError(String(e))}
  };
  useEffect(()=>{
    if(!ticket){setDetail(null);return}
    let active=true;
    void api('/tickets/'+selected).then(data=>{if(active)setDetail(data)})
      .catch(e=>{if(active){setDetail(null);setDialogError(String(e))}});
    return ()=>{active=false};
  },[ticket,selected]);
  const [events,setEvents] = useState<RunEvent[]>([]);
  const [placeholder,setPlaceholder] = useState('');
  const [olderRun,setOlderRun]=useState<Run|null>(null);
  const recentRun=state.runs.find(run=>run.id===selectedRun);
  const expandedRun=recentRun ?? (olderRun?.id===selectedRun ? olderRun : null);
  const needsLookup=loaded && !!selectedRun && !recentRun;
  useEffect(()=>{
    if(!needsLookup)return;
    let active=true;
    void api('/runs/'+selectedRun).then(run=>{if(active)setOlderRun(run)})
      .catch(e=>{if(active)setError(String(e))});
    return ()=>{active=false};
  },[needsLookup,selectedRun]);
  useEffect(() => {
    if (!selectedRun) return;
    let active = true;
    void api('/runs/' + selectedRun + '/events').then(saved => {
      if (!active) return;
      setEvents(live => mergeEvents(saved, live));
      setPlaceholder('No events yet.');
    }).catch(() => {
      if (active) setPlaceholder('Could not load run events.');
    });
    return () => { active = false; };
  }, [selectedRun]);
  useEffect(()=>{void refresh();const source=new EventSource('/api/events');source.onmessage=event=>{try{const message=JSON.parse(event.data);if(selectedRun && message.type==='event'&&message.data.runId===selectedRun)setEvents(current=>mergeEvents(current,[{...message.data,created_at:new Date().toISOString()}]));}catch{}void refresh()};const timer=setInterval(()=>void refresh(),10000);return()=>{source.onmessage=null;source.close();clearInterval(timer)};},[selectedRun]);
  useEffect(()=>{
    if(view!=='settings'&&!loginComplete)return;
    let active=true;
    void api('/providers').then(data=>{if(active)setProviders(data)}).catch(e=>{
      if(active&&loginComplete)setError(String(e));
    });
    return ()=>{active=false};
  },[view,loginComplete]);
  const act=async(fn:()=>Promise<any>,message='Saved')=>{
    const session=ticketSession.current;
    const reportError=selected?setDialogError:setError;
    const reportNotice=selected?setDialogNotice:setNotice;
    try{
      reportError('');
      reportNotice('');
      await fn();
      if(session===ticketSession.current)reportNotice(message);
      await refresh();
    }catch(error){
      if(session===ticketSession.current)reportError(String(error));
    }
  };
  useEffect(()=>{
    if(!login?.id||login.status!=='running')return;
    let active=true;
    let timer:ReturnType<typeof setTimeout>;
    const poll=async()=>{
      try{
        const result=await api('/login/'+login.id);
        if(active)setLogin(result);
      }catch(e){
        if(!active)return;
        if(e instanceof Error&&e.message==='Login session not found'){
          setLogin({id:login.id,provider:login.provider,status:'failed',output:'Login session expired. Please retry.'});
          return;
        }
        setError(String(e));
      }
      if(active)timer=setTimeout(poll,1500);
    };
    void poll();
    return ()=>{active=false;clearTimeout(timer)};
  },[login?.id,login?.status]);
  function openTicket(id:number, project:number, opener:HTMLElement|null) {
    resetTicket();
    trigger.current=opener;
    history.pushState({ticketOrigin:hash},'',routeHash('ticket',project,id));
    setWorkspace(readLocation());
  }

  function showTicket(event:React.MouseEvent<HTMLAnchorElement>, ticket:Ticket) {
    if(!isPlainClick(event))return;
    event.preventDefault();
    openTicket(ticket.id,ticket.project_id,event.currentTarget);
  }

  function closeTicket(deleted=false) {
    if(navigating.current || saving || (!deleted && !confirmDiscard()))return;
    if(origin!==null){
      navigating.current=true;
      history.back();
    }else{
      history.replaceState(null,'',routeHash('board',projectId));
      resetTicket();
      setWorkspace(readLocation());
    }
  }

  function followRun(event:React.MouseEvent<HTMLAnchorElement>) {
    if(!isPlainClick(event))return;
    if(navigating.current || !confirmDiscard()){
      event.preventDefault();
      return;
    }
    navigating.current=true;
  }
  const p=state.projects.find(x=>x.id===projectId), tickets=state.tickets.filter(t=>t.project_id===projectId);
  const session=ticketSession.current;
  const dependencies=selected ? state.tickets.filter(t=>t.project_id===ticketProject && t.id!==selected) : [];
  const roleLabels:any={clarify:'Clarify',implement:'Implement',test:'Tester',review:'Code review',ux:'UX designer'};
  const modelOptions=(provider:string)=>({codex:['gpt-6.3-astra','gpt-6.2-sol','gpt-6.1-terra','gpt-6-luna','gpt-5.6-luna'],claude:['claude-sonnet-4-5','claude-opus-4-5','claude-haiku-4-5'],ollama:(providers.ollama?.models?.length?providers.ollama.models:['llama3.2','qwen2.5-coder','deepseek-coder-v2'])}[provider]||[]);
  const avatar=(name:string)=>({fox:'🦊',owl:'🦉',wolf:'🐺',cat:'🐱',bear:'🐻',rabbit:'🐰',otter:'🦦',raven:'🐦‍⬛'} as Record<string,string>)[name]||'🐾';
  const currentAgent=(t:Ticket)=>{if(t.status==='done'||t.status==='draft')return undefined;const role=t.status==='ready_check'?'clarify':t.status==='test'?'test':'implement';return state.agents.find(a=>a.id===t.agent_assignments?.[role])||state.agents.find(a=>a.enabled!==false&&(a.roles||[a.role]).includes(role));};
  const saveProject=()=>act(async()=>{if(!projectDraft)return;const d=projectDraft;const result=await api(d.id?`/projects/${d.id}`:'/projects',d.id?'PUT':'POST',d);setProjectDraft(null);setView('board',0,d.id?projectId:result.id)},'Project saved');
  const saveTicket=async()=>{
    if(!draft || saving)return;
    setSaving(true);
    try{
      await act(async()=>{
        const result=await api(draft.id?`/tickets/${draft.id}`:'/tickets',draft.id?'PUT':'POST',draft);
        if(session!==ticketSession.current)return;
        setDraft(null);
        if(!draft.id){
          openTicket(result.id,draft.project_id,null);
          setDialogNotice('Ticket saved');
        }
      },'Ticket saved');
    }finally{
      setSaving(false);
    }
  };
  const updateProject=(key:string,value:any)=>setProjectDraft(d=>d?{...d,[key]:value}:d);
  const updateDefinition=(key:string,value:any)=>setProjectDraft(d=>d?{...d,definition:{...d.definition,[key]:value}}:d);
  const textField=(label:string,value:any,onChange:(v:string)=>void,multi:any=false,placeholder='')=><label className="field"><span>{label}</span>{multi===true?<textarea value={value||''} placeholder={placeholder} onChange={e=>onChange(e.target.value)}/>:<input value={value||''} placeholder={placeholder} onChange={e=>onChange(e.target.value)}/>}</label>;
  const badge=(status:string)=> <span className={'badge '+status.replaceAll('_','-')}>{status.replaceAll('_',' ')}</span>;
  return <div className="app">
    <aside className="sidebar"><div className="brand"><div className="brandmark">◆</div><div><strong>DarkFab</strong><small>Manager</small></div></div><div className="side-label">WORKSPACE</div><a className={view==='board'?'active':''} href={routeHash('board',projectId)}>▦ <span>Board</span></a><a className={view==='runs'?'active':''} href={routeHash('runs',projectId)}>◉ <span>Runs</span></a><a className={view==='decisions'?'active':''} href={routeHash('decisions',projectId)}>◇ <span>Needs attention</span></a><div className="side-label">CONFIGURATION</div><a className={view==='projects'?'active':''} href={routeHash('projects',projectId)}>▣ <span>Projects</span></a><a className={view==='settings'?'active':''} href={routeHash('settings',projectId,tab)}>⚙ <span>Settings</span></a><div className="side-bottom"><div className="online-dot"/> Local workspace · MCP ready</div></aside>
    <main><header><div className="crumb">WORKSPACE <span>/</span> {view==='settings'?'Settings':view==='runs'?'Runs':view==='decisions'?'Needs attention':view==='projects'?'Projects':'Board'}</div><div className="head-actions">{state.projects.length>0&&view!=='projects'&&<select value={projectId} onChange={e=>{setView('board',0,Number(e.target.value))}}>{state.projects.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select>}<button className="ghost" onClick={()=>void refresh()}>↻ Refresh</button></div></header>
      {loaded&&requested>0&&!selected&&requested!==projectId&&<div className="alert warning">Project unavailable. Showing the default workspace.</div>}
      {invalid&&<div className="alert warning">Unknown link. Showing the board.</div>}
      <div className={view==="settings"?"settings-feedback":undefined} aria-live="polite">
        {error&&<div className="alert error" onClick={()=>setError('')}>{error} <span>×</span></div>}{notice&&<div className="alert success" onClick={()=>setNotice('')}>{notice} <span>×</span></div>}
      </div>
      {view==='board'&&<section className="content"><div className="page-title"><div><div className="eyebrow">PROJECT BOARD</div><h1>{p?.name||'Your workspace'}</h1><p>{p?`${tickets.length} tickets · ${p.github_repo||'GitHub repository not set'}`:'Create a project to start managing work.'}</p></div><button className="primary" onClick={()=>{if(!p){setProjectDraft(emptyProject());setView('projects')}else{setDraft(emptyTicket(projectId));setView('board')}}}>+ {p?'New ticket':'New project'}</button></div>{p && <TicketBoard
        key={projectId}
        tickets={tickets}
        onOpenTicket={showTicket}
        refresh={refresh}
        moveTicket={(id, status, comment) => api(`/tickets/${id}/move`, 'POST', { status, comment })}
        moveSelected={(ids, status, comment) => api(`/projects/${projectId}/tickets/move`, 'POST', { ids, status, comment })}
        renderCard={t => {
          const agent = currentAgent(t);
          return <>
            <div className="card-top">
              <span>DF-{t.id}</span>
              <span className={`priority p${t.priority}`}>P{t.priority}</span>
            </div>
            <strong>{t.title}</strong>
            <p>{t.description || 'No description yet'}</p>
            <div className="card-foot">
              {t.flag ? badge(t.flag) : <span className="muted">No blockers</span>}
              {t.status !== 'done' && t.status !== 'draft' &&
                <span>{agent ? avatar(agent.avatar) : '🤖'} {agent?.name || 'Default agent'}</span>}
              {t.pr_url && <span>PR ↗</span>}
            </div>
          </>;
        }}
      />}{!selected&&draft&&<TicketDialog draft={draft} setDraft={setDraft} saveTicket={saveTicket} textField={textField} state={state}/>}</section>}
      {view==='projects'&&<section className="content narrow"><div className="page-title"><div><div className="eyebrow">WORKSPACE SETUP</div><h1>Projects</h1><p>Start with a repository, then add detail only when you need it.</p></div><button className="primary" onClick={()=>setProjectDraft(emptyProject())}>+ New project</button></div>{!projectDraft&&<div className="list">{state.projects.map(x=><div className="list-row" key={x.id}><div><strong>{x.name}</strong><small>{x.repo_path} · {x.github_repo||'Local project'}</small></div><div className="button-group"><button className="ghost" onClick={()=>act(()=>api(`/projects/${x.id}/initialize`,'POST'),'Repository initialized')}>Initialize</button><button className="ghost" onClick={()=>act(()=>api(`/projects/${x.id}/analyze`,'POST'),'Draft baseline created')}>Analyze</button><button className="ghost" onClick={()=>act(()=>api(`/projects/${x.id}/import-issues`,'POST'),'Issues imported')}>Import issues</button><button className="ghost" onClick={()=>setProjectDraft(structuredClone(x))}>Edit</button></div></div>)}</div>}{projectDraft&&<div className="panel form"><div className="panel-head"><div><h2>{projectDraft.id?'Edit project':'New project'}</h2><p className="muted">The quick start needs only a name and a repository.</p></div><button className="icon" onClick={()=>setProjectDraft(null)}>×</button></div><div className="form-grid"><label className="field"><span>Project name</span><input value={projectDraft.name} onChange={e=>updateProject('name',e.target.value)} placeholder="My project"/></label><label className="field"><span>Repository</span><select value={projectDraft.github_repo||''} onChange={e=>{const repo=githubRepos.find(x=>x.nameWithOwner===e.target.value);updateProject('github_repo',e.target.value);if(repo){updateProject('name',projectDraft.name||repo.name);updateProject('repo_path',repo.localPath||'')}}}><option value="">Local repository / no GitHub</option>{githubRepos.map(repo=><option key={repo.nameWithOwner} value={repo.nameWithOwner}>{repo.nameWithOwner}{repo.isPrivate?' · private':''}</option>)}</select></label></div><div className="button-group"><button className="ghost" onClick={async()=>{try{const repos=await api('/github/repos');setGithubRepos(repos)}catch(e){setError(String(e))}}}>Load GitHub repositories</button></div>{projectDraft.github_repo?<p className="muted">DarkFab clones this repository into its own data directory.</p>:textField('Local repository path',projectDraft.repo_path,v=>updateProject('repo_path',v),'false','Path to a repository inside the manager data directory')}{textField('Target branch',projectDraft.target_branch,v=>updateProject('target_branch',v))}<details><summary>Advanced project settings</summary><button className="ghost" onClick={async()=>{try{const info=await api(`/inspect?path=${encodeURIComponent(projectDraft.repo_path)}`);setInspection(info)}catch(e){setError(String(e))}}}>Inspect repository</button>{inspection&&<div className="summary"><strong>{inspection.git?'Git repository found':'No Git repository found'}</strong><p>Suggested values: {JSON.stringify(inspection.suggestions)}</p><button className="ghost" onClick={()=>{setProjectDraft({...projectDraft,definition:{...projectDraft.definition,...inspection.suggestions}});setInspection(null)}}>Apply suggestions</button></div>}<h3>Purpose and scope</h3><div className="form-grid">{['purpose','audience','behavior','scope','boundaries'].map(k=>textField(k[0].toUpperCase()+k.slice(1),projectDraft.definition[k],v=>updateDefinition(k,v),true))}</div><h3>Development and verification</h3><div className="form-grid">{['languages','frameworks','runtime','packageManager','database','architecture','conventions','installCommand','startCommand','buildCommand','testCommand','testEnvironment','qualityRules'].map(k=>textField(k.replace(/([A-Z])/g,' $1'),projectDraft.definition[k],v=>updateDefinition(k,v)))}</div>{textField('Required GitHub checks',(projectDraft.definition.requiredChecks||[]).join(', '),v=>updateDefinition('requiredChecks',v.split(',').map(x=>x.trim()).filter(Boolean)))}<div className="form-grid"><label className="field"><span>Worker limit</span><input type="number" min="1" max="10" value={projectDraft.definition.workerLimit||2} onChange={e=>updateDefinition('workerLimit',Number(e.target.value))}/></label><label className="field"><span>Merge method</span><select value={projectDraft.definition.mergeMethod||'squash'} onChange={e=>updateDefinition('mergeMethod',e.target.value)}><option value="squash">Squash</option><option value="merge">Merge commit</option></select></label></div><label className="checkbox-option"><input type="checkbox" checked={!!projectDraft.definition.mergeAfterReview} onChange={e=>updateDefinition('mergeAfterReview',e.target.checked)}/> Merge after review <small>Unchecked sends an explicit DO NOT MERGE instruction.</small></label>{roles.slice(0,3).map(role=><div className="form-grid" key={role}><label className="field"><span>{roleLabels[role]} provider</span><select value={projectDraft.definition.roleModels?.[role]?.provider||''} onChange={e=>updateDefinition('roleModels',{...projectDraft.definition.roleModels,[role]:{provider:e.target.value,model:projectDraft.definition.roleModels?.[role]?.model||''}})}><option value="">Global default</option><option value="codex">Codex</option><option value="claude">Claude</option><option value="ollama">Ollama</option></select></label><label className="field"><span>{roleLabels[role]} model</span><select value={projectDraft.definition.roleModels?.[role]?.model||''} onChange={e=>updateDefinition('roleModels',{...projectDraft.definition.roleModels,[role]:{provider:projectDraft.definition.roleModels?.[role]?.provider||'codex',model:e.target.value}})}><option value="">Provider default</option>{modelOptions(projectDraft.definition.roleModels?.[role]?.provider||'codex').map((m:string)=><option key={m}>{m}</option>)}</select></label></div>)}{textField('Additional instructions',projectDraft.definition.notes,v=>updateDefinition('notes',v),true)}</details><div className="summary"><strong>Ready to create</strong><p>{projectDraft.name||'Unnamed project'} · {projectDraft.github_repo||'Local only'}</p></div><div className="form-actions"><button className="ghost" onClick={()=>setProjectDraft(null)}>Cancel</button><button className="primary" onClick={saveProject}>Save project</button></div></div>}</section>}
      {selected>0&&<TicketDetails key={selected} id={selected} trigger={trigger.current} editing={!!draft} close={()=>closeTicket()}>
        {dialogError&&<div role="alert" className="alert error">{dialogError}</div>}
        {dialogNotice&&<div role="status" className="alert success">{dialogNotice}</div>}
        {draft?<fieldset disabled={saving} className="panel form"><div className="panel-head"><h1>{draft.id?`Edit DF-${draft.id}`:'New ticket'}</h1></div>{textField('Title',draft.title,v=>setDraft({...draft,title:v}))}<label className="field"><span>Type</span><select value={draft.ticket_type} onChange={e=>setDraft({...draft,ticket_type:e.target.value as 'story'|'bugfix'})}><option value="feature">Feature</option><option value="bugfix">Bug</option></select></label>{textField('Description',draft.description,v=>setDraft({...draft,description:v}),true)}{textField('Desired behavior',draft.desired_behavior,v=>setDraft({...draft,desired_behavior:v}),true)}{textField('Unacceptable behavior',draft.unacceptable_behavior,v=>setDraft({...draft,unacceptable_behavior:v}),true)}{textField('Acceptance criteria',draft.acceptance,v=>setDraft({...draft,acceptance:v}),true)}{textField('Implementation instructions',draft.instructions,v=>setDraft({...draft,instructions:v}),true)}{textField('Additional test instructions',draft.test_instructions,v=>setDraft({...draft,test_instructions:v}),true)}{textField('Test command override',draft.check_config?.testCommand||'',v=>setDraft({...draft,check_config:{...draft.check_config,testCommand:v}}))}<div className="form-grid">{textField('HTTP check URL',draft.check_config?.http?.[0]?.url||'',v=>setDraft({...draft,check_config:{...draft.check_config,http:[{...draft.check_config?.http?.[0],url:v}]}}))}<label className="field"><span>HTTP method</span><select value={draft.check_config?.http?.[0]?.method||'GET'} onChange={e=>setDraft({...draft,check_config:{...draft.check_config,http:[{...draft.check_config?.http?.[0],method:e.target.value}]}})}><option>GET</option><option>POST</option><option>PUT</option><option>DELETE</option></select></label>{textField('Expected HTTP status',draft.check_config?.http?.[0]?.expectedStatus||'',v=>setDraft({...draft,check_config:{...draft.check_config,http:[{...draft.check_config?.http?.[0],expectedStatus:Number(v)||200}]}}))}{textField('Credential environment variable',draft.check_config?.http?.[0]?.credentialEnv||'',v=>setDraft({...draft,check_config:{...draft.check_config,http:[{...draft.check_config?.http?.[0],credentialEnv:v}]}}))}</div><div className="form-grid"><label className="field"><span>Priority</span><select value={draft.priority} onChange={e=>setDraft({...draft,priority:Number(e.target.value)})}>{[1,2,3,4].map(n=><option value={n} key={n}>P{n}</option>)}</select></label>{['implement','test'].map(role=>textField(`Required ${role} capabilities (comma separated)`,(draft.required_capabilities?.[role]||[]).join(', '),v=>setDraft({...draft,required_capabilities:{...draft.required_capabilities,[role]:v.split(',').map(x=>x.trim()).filter(Boolean)}})))}{roles.map(role=><label className="field" key={'assignment-'+role}><span>{role} profile</span><select value={draft.agent_assignments?.[role]||''} onChange={e=>setDraft({...draft,agent_assignments:{...draft.agent_assignments,[role]:Number(e.target.value)||0}})}><option value="">Project default</option>{state.agents.filter(a=>a.enabled!==false&&(a.roles||[a.role]).includes(role)).map(a=><option key={a.id} value={a.id}>{a.name} ({(a.roles||[a.role]).join(', ')}) · {a.provider} {a.model}</option>)}</select></label>)}{roles.slice(0,3).map(role=><div className="model-row" key={role}><span>{role} agent</span><select value={draft.role_models?.[role]?.provider||''} onChange={e=>setDraft({...draft,role_models:{...draft.role_models,[role]:{provider:e.target.value,model:draft.role_models?.[role]?.model||''}}})}><option value="">Project default</option><option value="codex">Codex</option><option value="claude">Claude</option><option value="ollama">Ollama</option></select><input placeholder="Model ID (optional)" value={draft.role_models?.[role]?.model||''} onChange={e=>setDraft({...draft,role_models:{...draft.role_models,[role]:{provider:draft.role_models?.[role]?.provider||'codex',model:e.target.value}}})}/></div>)}</div><div className="form-actions"><button className="ghost" onClick={()=>{if(!dirty||window.confirm("Discard unsaved edits?"))setDraft(null)}}>Cancel</button><button className="primary" onClick={saveTicket}>Save ticket</button></div></fieldset>:detail?.id===selected?<><div className="page-title"><div><div className="eyebrow">TICKET DF-{detail.id} · REVISION {detail.revision}</div><h1>{detail.title}</h1><div className="status-line">{badge(detail.status)}{detail.flag&&badge(detail.flag)}<span>{detail.ticket_type||'story'} · Priority P{detail.priority}</span>{detail.status!=='done'&&detail.status!=='draft'&&<span>{currentAgent(detail)?avatar(currentAgent(detail).avatar):'🤖'} {currentAgent(detail)?.name||'Default agent'}</span>}{detail.pr_url&&<a href={detail.pr_url} target="_blank">Open pull request ↗</a>}</div></div><div className="button-group"><button className="ghost" onClick={()=>{original.current=detail;setDraft({...detail})}}>Edit</button><button className="danger" onClick={()=>{if(window.confirm(comment?'Delete ticket and discard unsent comment?':'Delete ticket?'))void act(async()=>{await api(`/tickets/${detail.id}`,'DELETE');if(session===ticketSession.current)closeTicket(true)},'Ticket deleted')}}>Delete</button>{detail.status==='draft'&&<button className="primary" onClick={()=>act(()=>api(`/tickets/${detail.id}/approve`,'POST'), 'Ready Check started')}>Approve for Ready Check</button>}{detail.flag==='paused'?<button className="primary" onClick={()=>act(()=>api(`/tickets/${detail.id}/resume`,'POST'),'Resumed')}>Resume</button>:detail.flag&&['interrupted','cancelled','blocked','auth','quota','environment','model','approval_needed','capability','checks_failed','merge_wait','stale'].includes(detail.flag)?<button className="primary" onClick={()=>act(()=>api(`/tickets/${detail.id}/resume`,'POST'),'Resumed')}>Retry / resume</button>:detail.status!=='done'&&<button className="ghost" onClick={()=>act(()=>api(`/tickets/${detail.id}/pause`,'POST'),'Paused')}>Pause</button>}</div></div>{detail.wait_reason&&<div className="alert warning">{detail.wait_reason}{detail.retry_at&&<p>Automatic retry #{detail.retry_count} at {new Date(detail.retry_at).toLocaleString()}</p>}</div>}<div className="detail-grid"><div><div className="panel"><h2>Description</h2><p className="prose">{detail.description||'No description.'}</p><h2>Desired behavior</h2><p className="prose">{detail.desired_behavior||'Not specified.'}</p><h2>Unacceptable behavior</h2><p className="prose">{detail.unacceptable_behavior||'Not specified.'}</p><h2>Required capabilities</h2><p className="prose">{Object.entries(detail.required_capabilities||{}).map(([role,skills])=>`${role}: ${(skills as string[]).join(', ')}`).join(' · ')||'None.'}</p><h2>Acceptance criteria</h2><p className="prose">{detail.acceptance||'No criteria.'}</p><h2>Instructions</h2><p className="prose">{detail.instructions||'Use project defaults.'}</p><h2>Test instructions</h2><p className="prose">{detail.test_instructions||'Use project defaults.'}</p></div><div className="panel"><h2>Discussion</h2>{detail.comments?.map((c:any)=><div className="comment" key={c.id}><strong>{c.author}</strong><small>{c.created_at}</small><p>{c.body}</p></div>)}<textarea placeholder="Add a comment or answer a question…" value={comment} onChange={e=>setComment(e.target.value)}/><button className="primary" onClick={()=>act(async()=>{await api(`/tickets/${detail.id}/comments`,'POST',{body:comment});if(session===ticketSession.current)setComment(current=>current===comment?'':current)},'Comment added')}>Comment</button></div></div><div><div className="panel"><h2>Dependencies</h2><div className="checkbox-list">{dependencies.map(t=><label key={t.id}><input type="checkbox" checked={detail.dependencies?.includes(t.id)||false} onChange={e=>{const ids=e.target.checked?[...(detail.dependencies||[]),t.id]:(detail.dependencies||[]).filter((x:number)=>x!==t.id);void act(()=>api(`/tickets/${detail.id}/dependencies`,'PUT',{ids}),'Dependencies updated')}}/> DF-{t.id} {t.title}</label>)}</div>{!dependencies.length&&<p className="muted">No other tickets.</p>}</div><div className="panel"><h2>Effective instructions</h2><select onChange={e=>void api(`/tickets/${detail.id}/instructions/${e.target.value}`).then(value=>{if(session===ticketSession.current)setPreview(value)}).catch(error=>{if(session===ticketSession.current)setDialogError(String(error))})} defaultValue=""><option value="" disabled>Select role</option>{roles.map(r=><option key={r} value={r}>{r}</option>)}</select>{preview&&<pre className="snapshot">{JSON.stringify(preview,null,2)}</pre>}</div><div className="panel"><h2>Checks</h2>{detail.checks?.map((c:any)=><div className="check" key={c.id}>{badge(c.status)} <span>{c.kind}</span><small>{c.evidence}</small></div>)}{!detail.checks?.length&&<p className="muted">No checks yet.</p>}</div><div className="panel"><h2>Work history</h2>{detail.runs?.map((r:any)=><a className="run-link" key={r.id} href={routeHash('runs',ticketProject,r.id)} onClick={followRun}><span>#{r.id} · {r.snapshot?.agent?.name||'Default agent'} · {r.role} · {r.provider} {r.model} · {r.started_at}</span>{badge(r.status)}</a>)}</div></div></div></>:!dialogError&&<p role="status">{loaded&&!ticket?`Ticket DF-${selected} is unavailable.`:'Loading ticket…'}</p>}
      </TicketDetails>}
      {view==='runs'&&<section className="content narrow"><div className="page-title"><div><div className="eyebrow">AUTOMATION</div><h1>Runs</h1><p>Live agent activity and saved results.</p></div><button className="ghost" onClick={()=>act(()=>api('/settings','PUT',{paused:!state.settings.paused}),state.settings.paused?'Scheduler resumed':'Scheduler paused')}>{state.settings.paused?'Resume scheduler':'Pause scheduler'}</button></div><RunList projectId={projectId} runs={state.runs} selected={expandedRun} events={events} placeholder={placeholder} badge={badge} cancel={id=>act(()=>api(`/runs/${id}/cancel`,'POST'),'Cancellation requested')}/></section>}
      {view==='decisions'&&<section className="content narrow"><div className="page-title"><div><div className="eyebrow">HUMAN INPUT</div><h1>Needs attention</h1><p>Tickets waiting for your decision or an external prerequisite.</p></div></div><div className="list">{state.tickets.filter(t=>t.flag&&t.flag!=='dependency'&&t.flag!=='checks_pending').map(t=><a className="list-row action-row" key={t.id} href={routeHash('ticket',t.project_id,t.id)} data-ticket-id={t.id} onClick={e=>showTicket(e,t)} aria-haspopup="dialog"><div><strong>DF-{t.id} · {t.title}</strong><small>{t.wait_reason||t.flag}</small></div>{badge(t.flag)}</a>)}</div></section>}
      {view==='settings'&&<SettingsPanel state={state} setState={setState} providers={providers} setProviders={setProviders} login={login} setLogin={setLogin} agentDraft={agentDraft} setAgentDraft={setAgentDraft} projectId={projectId} jobDraft={jobDraft} setJobDraft={setJobDraft} act={act} textField={textField} modelOptions={modelOptions} selectedTab={tab}/>}
    </main></div>;
}
const settingsBadge=(status:string)=><span className={'badge '+status.replaceAll('_','-')}>{status.replaceAll('_',' ')}</span>;
function TicketDetails({id,trigger,editing,close,children}:{
  id:number; trigger:HTMLElement|null; editing:boolean; close:()=>void; children:React.ReactNode
}){
  const dialog=React.useRef<HTMLDialogElement>(null);
  const backdrop=React.useRef(false);
  React.useLayoutEffect(()=>{
    const node=dialog.current!;
    const {scrollX,scrollY}=window;
    node.showModal();
    return ()=>{
      node.close();
      const opener=trigger?.isConnected ? trigger
        : document.querySelector<HTMLElement>(`[data-ticket-id="${id}"]`)
          ?? document.querySelector<HTMLElement>('.sidebar .active');
      opener?.focus({preventScroll:true});
      window.scrollTo({left:scrollX,top:scrollY,behavior:'instant'});
    };
  },[id,trigger]);
  React.useLayoutEffect(()=>{
    const node=dialog.current!;
    node.scrollTop=0;
    node.querySelector<HTMLElement>(editing?'input':'button')?.focus({preventScroll:true});
  },[editing]);
  return <dialog ref={dialog} className="ticket-details" aria-label={`Ticket DF-${id}`}
    onCancel={event=>{event.preventDefault();close()}}
    onPointerDown={event=>{backdrop.current=event.target===event.currentTarget}}
    onClick={event=>{if(backdrop.current&&event.target===event.currentTarget)close()}}>
    <div className="ticket-toolbar">
      <strong>DF-{id}</strong>
      <button className="icon" aria-label="Close ticket" onClick={close}>×</button>
    </div>
    <div className="ticket-body">{children}</div>
  </dialog>
}
function TicketDialog({draft,setDraft,saveTicket,textField,state}:any){
  const assignable=(role:string)=>state.agents.filter((a:any)=>(a.enabled!==false)&&(a.roles||[a.role]).includes(role));
  const setAssignment=(role:string,value:string)=>setDraft({...draft,agent_assignments:{...draft.agent_assignments,[role]:Number(value)||0}});
  const reviewers=draft.review_agents||[];
  return <div className="modal-backdrop"><div className="modal panel form ticket-editor"><div className="panel-head"><div><h2>{draft.id?'Edit ticket':'New ticket'}</h2><p className="muted">Define the work in the main area and the worker chain on the right.</p></div><button className="icon" onClick={()=>setDraft(null)}>×</button></div><div className="ticket-layout"><div>{textField('Title',draft.title,(v:string)=>setDraft({...draft,title:v}))}<label className="field"><span>Type</span><select value={draft.ticket_type||'feature'} onChange={e=>setDraft({...draft,ticket_type:e.target.value})}><option value="feature">Feature</option><option value="bugfix">Bug</option></select></label>{textField('Description',draft.description,(v:string)=>setDraft({...draft,description:v}),true)}{textField('Desired behavior',draft.desired_behavior,(v:string)=>setDraft({...draft,desired_behavior:v}),true)}{textField('Unacceptable behavior',draft.unacceptable_behavior,(v:string)=>setDraft({...draft,unacceptable_behavior:v}),true)}{textField('Acceptance criteria',draft.acceptance,(v:string)=>setDraft({...draft,acceptance:v}),true)}</div><aside className="ticket-sidebar"><h3>Workers</h3><p className="muted">Empty means the default agent for that role.</p>{['clarify','implement','test'].map((role:string)=><label className="field" key={role}><span>{role}</span><select value={draft.agent_assignments?.[role]||''} onChange={e=>setAssignment(role,e.target.value)}><option value="">Default agent</option>{assignable(role).map((a:any)=><option value={a.id} key={a.id}>{a.name}</option>)}</select></label>)}<label className="field"><span>Reviewers, in order</span><div className="checkbox-list">{assignable('review').map((a:any)=><label key={a.id}><input type="checkbox" checked={reviewers.includes(a.id)} onChange={e=>setDraft({...draft,review_agents:e.target.checked?[...reviewers,a.id]:reviewers.filter((id:number)=>id!==a.id)})}/> {a.name}</label>)}</div></label></aside></div><div className="form-actions"><button className="ghost" onClick={()=>setDraft(null)}>Cancel</button><button className="primary" onClick={saveTicket}>{draft.id?'Save ticket':'Create draft'}</button></div></div></div>
}
function RunJobButton({job,act}:any){
  const [pending,setPending]=useState(false);
  async function start(event:React.MouseEvent<HTMLButtonElement>){
    if(pending || event.detail>1)return;
    setPending(true);
    try {
      await act(()=>api(`/jobs/${job.id}/run`,'POST'),`Run requested for ${job.title}`);
    } finally { setPending(false); }
  }
  return <button className="ghost run-job" title="Run now" aria-label={`Run now — ${job.title}`} disabled={pending} onClick={start}>
    {pending?'Starting…':<FontAwesomeIcon icon={faPlay}/>}
  </button>;
}

function SettingsPanel({state,setState,providers,setProviders,login,setLogin,agentDraft,setAgentDraft,projectId,jobDraft,setJobDraft,act,textField,modelOptions,selectedTab}:any){
  const tab=selectedTab;
  const [roleDraft,setRoleDraft]=useState<any>(null),[mcpSetup,setMcpSetup]=useState<any>(null);
  const labels:any={clarify:'Clarify',implement:'Implement',test:'Tester',review:'Code review',ux:'UX designer'};
  const roleCatalog=state.roleCatalog||[];
  const invalidAgent=(a:any)=>!a.name?.trim()||!a.roles.length||!a.provider?.trim()||!a.model?.trim();
  const glyphs:any={fox:'🦊',owl:'🦉',wolf:'🐺',cat:'🐱',bear:'🐻',rabbit:'🐰',otter:'🦦',raven:'🐦‍⬛'};
  const profileChoices=['fox','owl','wolf','cat','bear','rabbit','otter','raven'];
  const startLogin=async(name:string)=>act(async()=>{const result=await api(`/login/${name}`,'POST');setLogin({id:result.id,provider:name,status:'running',output:''})},'Login started');
  const saveAgent=()=>act(async()=>{await api(agentDraft.id?`/agents/${agentDraft.id}`:'/agents',agentDraft.id?'PUT':'POST',agentDraft);setAgentDraft(null)},'Agent saved');
  const saveRole=()=>act(async()=>{if(roleDraft.newRole){await api('/roles/catalog','POST',{key:roleDraft.role,name:roleDraft.name,icon:roleDraft.icon});await api(`/roles/${roleDraft.role}/0`,'PUT',{instructions:roleDraft.instructions})}else await api(`/roles/${roleDraft.role}/${roleDraft.scope}`,'PUT',{instructions:roleDraft.instructions})},'Role saved');
  return <section className="content narrow"><div className="page-title"><div><div className="eyebrow">CONFIGURATION</div><h1>Settings</h1><p>Configure providers, worker profiles, roles and scheduled jobs.</p></div></div>
    <div className="tabs"><a className={tab==='providers'?'active':''} href={routeHash('settings',projectId,'providers')}>Providers</a><a className={tab==='agents'?'active':''} href={routeHash('settings',projectId,'agents')}>Agents</a><a className={tab==='roles'?'active':''} href={routeHash('settings',projectId,'roles')}>Roles</a><a className={tab==='scheduler'?'active':''} href={routeHash('settings',projectId,'scheduler')}>Scheduler</a></div>
    {tab==='providers'&&<><div className="panel"><h2>Providers</h2><div className="provider-grid">{['codex','claude','ollama','github'].map((name:string)=><div className="provider" key={name}><strong>{name[0].toUpperCase()+name.slice(1)}</strong>{settingsBadge(providers[name]?.available?'available':'unavailable')}{providers[name]?.available&&providers[name]?.authenticated===true&&settingsBadge('signed in')}{providers[name]?.available&&providers[name]?.authenticated===false&&settingsBadge('login required')}<small>{providers[name]?.detail||'Checking…'}</small><small>{providers[name]?.models?.join(', ')}</small>{name!=='ollama'&&<button className="ghost" disabled={login?.status==='running'} onClick={()=>startLogin(name)}>Sign in</button>}{(name==='codex'||name==='claude')&&<button className="ghost" onClick={()=>act(async()=>{const result=await api('/mcp/setup','POST',{provider:name});setMcpSetup(result);if(!result.configured)throw new Error(result.message)},'MCP registration verified')}>Set up application MCP</button>}</div>)}</div>{login&&<div className="summary" key={login.id}>
      <strong>{login.provider} login · {login.status}</strong>
      <pre role="status" className="snapshot">{login.output||'Waiting for login instructions…'}</pre>
      {login.url&&<p><a href={login.url} target="_blank" rel="noopener noreferrer">Open Claude authorization ↗</a></p>}
      {login.acceptsCode&&<form autoComplete="off" onSubmit={event=>{
        event.preventDefault();
        const input=event.currentTarget.querySelector('input')!;
        const code=input.value.trim();
        input.value='';
        void act(()=>api('/login/'+login.id+'/code','POST',{code}),'Code submitted');
      }}>
        <label className="field">Authorization code<input type="password" autoComplete="off" required maxLength={4096}/></label>
        <button className="primary">Submit code</button>
      </form>}
      {login.status==='running'?<button className="ghost" onClick={()=>act(async()=>{
        setLogin(await api('/login/'+login.id+'/cancel','POST'));
      },'Login status updated')}>Cancel login</button>:login.status!=='complete'&&<button className="ghost" onClick={()=>startLogin(login.provider)}>Retry login</button>}
    </div>}<button className="ghost" onClick={()=>void api('/providers').then(setProviders)}>Check availability</button></div><div className="panel"><h2>Agent permissions</h2><label className="field"><span>Codex approvals</span><select value={state.settings.agentPermissions?.codexApproval||'never'} onChange={e=>setState((s:any)=>({...s,settings:{...s.settings,agentPermissions:{...s.settings.agentPermissions,codexApproval:e.target.value}}}))}><option value="never">Never prompt</option><option value="on-request" disabled>Manual approval unavailable in background runs</option></select></label><label className="field"><span>Claude mode</span><select value={state.settings.agentPermissions?.claudeMode||'acceptEdits'} onChange={e=>setState((s:any)=>({...s,settings:{...s.settings,agentPermissions:{...s.settings.agentPermissions,claudeMode:e.target.value}}}))}><option value="manual">Manual</option><option value="acceptEdits">Accept edits</option><option value="auto">Auto</option></select></label><button className="primary" onClick={()=>act(()=>api('/settings','PUT',{agentPermissions:state.settings.agentPermissions}))}>Save permissions</button></div><div className="panel"><h2>Worker limits</h2><p className="muted">Maximum simultaneous runs per provider. Todo tickets wait for a free matching slot.</p>{['codex','claude','ollama'].map((provider:string)=><label className="field" key={provider}><span>{provider}</span><input type="number" min="0" max="20" value={state.settings.providerLimits?.[provider]??2} onChange={e=>setState((s:any)=>({...s,settings:{...s.settings,providerLimits:{...s.settings.providerLimits,[provider]:Number(e.target.value)}}}))}/></label>)}<button className="primary" onClick={()=>act(()=>api('/settings','PUT',{providerLimits:state.settings.providerLimits}))}>Save worker limits</button></div>{mcpSetup&&<div className="summary"><strong>{mcpSetup.provider} MCP configuration</strong><p>{mcpSetup.message}</p><pre className="snapshot">{mcpSetup.output}{`\n\nCommand:\n${mcpSetup.command}`}</pre></div>}</>}
    {(tab==='agents'||tab==='roles')&&<div className="creation-actions">
      <button type="button" className="primary" disabled={!!agentDraft||!!roleDraft}
        aria-label={tab==='agents'?'Create agent':'Create role'}
        onClick={()=>tab==='agents'
          ? setAgentDraft({name:'',roles:[],provider:'',model:'',avatar:'fox',instructions:'',capabilities:'',permissions:{},enabled:true,thinking_level:'medium'})
          : setRoleDraft({newRole:true,role:'',name:'',icon:'✦',scope:0,instructions:''})}>
        {tab==='agents'?'+ Agent':'+ Role'}
      </button>
    </div>}
    {tab==='agents'&&<><div className="panel"><div className="panel-head"><h2>Worker profiles</h2></div><div className="provider-grid">{state.agents.map((a:any)=><button className={'provider agent-tile '+(invalidAgent(a)?'invalid':'')} key={a.id} onClick={()=>setAgentDraft({...a,role:undefined})}><span className="profile-glyph">{glyphs[a.avatar]||'✦'}</span><strong>{a.name||'Unnamed agent'}</strong><small>{roleNames(roleCatalog,a.roles)} · {a.provider||'Provider missing'} {a.model||'Model missing'}</small><small>{a.capabilities||'General worker'}</small></button>)}</div></div></>}
    {tab==='scheduler'&&<><div className="panel"><div className="panel-head"><div><h2>Scheduler</h2><p className="muted">Run project or global agent jobs on a schedule.</p></div><button className="primary" onClick={()=>setJobDraft({scope:'global',project_id:null,agent_id:null,title:'',instructions:'',utc_time:'03:00',timezone:Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC',enabled:1})}>+ New job</button></div><div className="list">{state.jobs?.map((job:any)=><div className="list-row" key={job.id}><div><strong>{job.title}</strong><small>{job.utc_time} · {job.timezone} · {job.scope} {job.project_name||''}</small></div><div className="button-group"><span>{settingsBadge(job.enabled?'enabled':'disabled')}</span><RunJobButton job={job} act={act}/><button className="ghost" onClick={()=>setJobDraft({...job})}>Edit</button></div></div>)}</div></div>{jobDraft&&<div className="panel form"><div className="panel-head"><h2>{jobDraft.id?'Edit job':'New scheduled job'}</h2><button className="icon" onClick={()=>setJobDraft(null)}>×</button></div>{textField('Title',jobDraft.title,(v:string)=>setJobDraft({...jobDraft,title:v}))}{textField('Instructions',jobDraft.instructions,(v:string)=>setJobDraft({...jobDraft,instructions:v}),true)}<div className="form-grid"><label className="field"><span>Scope</span><select value={jobDraft.scope} onChange={e=>setJobDraft({...jobDraft,scope:e.target.value,project_id:e.target.value==='global'?null:jobDraft.project_id||projectId})}><option value="global">All projects / container</option><option value="project">Project</option></select></label><label className="field"><span>Project</span><select disabled={jobDraft.scope==='global'} value={jobDraft.project_id||''} onChange={e=>setJobDraft({...jobDraft,project_id:Number(e.target.value)})}><option value="">Choose project</option>{state.projects.map((p:any)=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label><label className="field"><span>Agent</span><select value={jobDraft.agent_id||''} onChange={e=>setJobDraft({...jobDraft,agent_id:e.target.value?Number(e.target.value):null})}><option value="">Default worker</option>{state.agents.map((a:any)=><option key={a.id} value={a.id}>{a.name}</option>)}</select></label><label className="field"><span>Time</span><input type="time" value={jobDraft.utc_time} onChange={e=>setJobDraft({...jobDraft,utc_time:e.target.value})}/></label><label className="field"><span>Timezone</span><input value={jobDraft.timezone} onChange={e=>setJobDraft({...jobDraft,timezone:e.target.value})}/></label></div><label className="checkbox-option"><input type="checkbox" checked={!!jobDraft.enabled} onChange={e=>setJobDraft({...jobDraft,enabled:e.target.checked?1:0})}/> Enabled</label><div className="form-actions"><button className="ghost" onClick={()=>setJobDraft(null)}>Cancel</button><button className="primary" onClick={()=>act(async()=>{const payload={...jobDraft,project_id:jobDraft.scope==='global'?null:Number(jobDraft.project_id)||null,agent_id:Number(jobDraft.agent_id)||null};await api(jobDraft.id?`/jobs/${jobDraft.id}`:'/jobs',jobDraft.id?'PUT':'POST',payload);setJobDraft(null);setState(await api('/state'))},'Schedule saved')}>Save job</button></div></div>}</>}
    {tab==='roles'&&<><div className="tile-grid">{roleCatalog.map((role:any)=><button className="role-tile" key={role.key} onClick={()=>setRoleDraft({role:role.key,scope:0,instructions:state.roles.find((x:any)=>x.role===role.key&&x.project_id===0)?.instructions||''})}><span className="role-icon">{role.icon||'✦'}</span><strong>{role.name}</strong><small>{state.agents.filter((a:any)=>a.roles.includes(role.key)).length} agents</small><p>{state.roles.find((x:any)=>x.role===role.key&&x.project_id===0)?.instructions||'Default instructions'}</p></button>)}</div></>}
    {agentDraft&&<div className="modal-backdrop"><div className="modal panel"><div className="panel-head"><div><h2>{agentDraft.id?'Edit agent':'New agent'}</h2><p className="muted">A worker is a named profile with its own model and prompt.</p></div><button className="icon" onClick={()=>setAgentDraft(null)}>×</button></div>{textField('Name',agentDraft.name,(v:string)=>setAgentDraft({...agentDraft,name:v}))}<div className="form-grid"><RoleSelector catalog={roleCatalog} selected={agentDraft.roles} onChange={roles=>setAgentDraft({...agentDraft,roles})}/><label className="field"><span>Provider</span><select value={agentDraft.provider} onChange={e=>setAgentDraft({...agentDraft,provider:e.target.value})}><option value="">Choose a provider</option>{['codex','claude','ollama'].map(p=><option key={p}>{p}</option>)}</select></label><label className="field"><span>Model</span><select value={agentDraft.model} onChange={e=>setAgentDraft({...agentDraft,model:e.target.value})}><option value="">Choose a model</option>{modelOptions(agentDraft.provider).map((m:string)=><option key={m}>{m}</option>)}</select></label><label className="field"><span>Thinking level</span><select value={agentDraft.thinking_level||'medium'} onChange={e=>setAgentDraft({...agentDraft,thinking_level:e.target.value})}><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option><option value="xhigh">Extra high</option></select></label></div><label className="field"><span>Profile picture</span><div className="profile-picker">{profileChoices.map(choice=><button type="button" className={agentDraft.avatar===choice?'selected':''} key={choice} onClick={()=>setAgentDraft({...agentDraft,avatar:choice})}>{glyphs[choice]}</button>)}</div></label>{textField('Capabilities',agentDraft.capabilities,(v:string)=>setAgentDraft({...agentDraft,capabilities:v}))}{textField('System prompt / instructions',agentDraft.instructions,(v:string)=>setAgentDraft({...agentDraft,instructions:v}),true)}<div className="form-grid"><label className="field"><span>Codex approval</span><select value={agentDraft.permissions?.codexApproval||''} onChange={e=>setAgentDraft({...agentDraft,permissions:{...agentDraft.permissions,codexApproval:e.target.value}})}><option value="">Global default</option><option value="never">Never prompt</option><option value="on-request" disabled>Manual approval unavailable in background runs</option><option value="auto-review">Automatic review (requires Codex sandbox)</option></select></label><label className="field"><span>Claude mode</span><select value={agentDraft.permissions?.claudeMode||''} onChange={e=>setAgentDraft({...agentDraft,permissions:{...agentDraft.permissions,claudeMode:e.target.value}})}><option value="">Global default</option><option value="manual">Manual</option><option value="acceptEdits">Accept edits</option><option value="auto">Auto</option></select></label></div><label className="checkbox-option"><input type="checkbox" checked={agentDraft.enabled!==false} onChange={e=>setAgentDraft({...agentDraft,enabled:e.target.checked})}/> Agent enabled</label><div className="form-actions"><button className="ghost" onClick={()=>setAgentDraft(null)}>Cancel</button><button className="primary" onClick={saveAgent}>Save agent</button></div></div></div>}
    {roleDraft&&<div className="modal-backdrop"><div className="modal panel"><div className="panel-head"><h2>{roleDraft.newRole?'New role':(roleCatalog.find((r:any)=>r.key===roleDraft.role)?.name||roleDraft.role)}</h2><button className="icon" onClick={()=>setRoleDraft(null)}>×</button></div>{roleDraft.newRole&&<div className="form-grid">{textField('Role name',roleDraft.name,(v:string)=>setRoleDraft({...roleDraft,name:v}))}{textField('Role key',roleDraft.role,(v:string)=>setRoleDraft({...roleDraft,role:v.toLowerCase().replace(/[^a-z0-9_-]+/g,'-')}))}</div>}{roleDraft.newRole&&textField('Role icon',roleDraft.icon,(v:string)=>setRoleDraft({...roleDraft,icon:v}))}<label className="field"><span>Scope</span><select disabled={!!roleDraft.newRole} value={roleDraft.scope} onChange={e=>{const scope=Number(e.target.value);setRoleDraft({...roleDraft,scope,instructions:state.roles.find((x:any)=>x.role===roleDraft.role&&x.project_id===scope)?.instructions||''})}}><option value={0}>Global</option>{state.projects.map((p:any)=><option value={p.id} key={p.id}>{p.name}</option>)}</select></label><label className="field"><span>Role prompt</span><textarea value={roleDraft.instructions} onChange={e=>setRoleDraft({...roleDraft,instructions:e.target.value})}/></label><div className="form-actions"><button className="ghost" onClick={()=>act(()=>api(`/roles/${roleDraft.role}/${roleDraft.scope}/reset`,'POST'),'Defaults restored')}>Restore default</button><button className="primary" onClick={()=>{void saveRole();setRoleDraft(null)}}>Save role</button></div></div></div>}
  </section>
}
createRoot(document.getElementById('root')!).render(<App/>);
